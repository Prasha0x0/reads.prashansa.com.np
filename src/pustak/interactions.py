from __future__ import annotations

import argparse
import json
import logging
import sys
import warnings
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb
import polars as pl

from pustak.fetch import raw_path
from pustak.ol import _canonical_keys, _copy_parquet, _database, _literal
from pustak.paths import PROC
from pustak.resolve import MatchReport, goodbooks_isbn
from pustak.runs import start_run

_LOG = logging.getLogger(__name__)
_SHELF = pl.Enum(["read", "to_read", "current", "dnf"])
_SCHEMA = {
    "user": pl.Int32,
    "item": pl.Int32,
    "rating": pl.Int8,
    "shelf": _SHELF,
    "ts": pl.Datetime("us"),
    "seq": pl.Int64,
}
_UCSD_FILE = "goodreads_interactions_dedup.json.gz"


def _text(books: pl.DataFrame, column: str) -> pl.Expr:
    if column not in books.columns:
        return pl.lit(None, dtype=pl.String)
    value = pl.col(column).cast(pl.String).str.strip_chars()
    return pl.when(value != "").then(value)


def _strings(*values: pl.Expr) -> pl.Expr:
    return pl.concat_list(*values).list.drop_nulls().list.unique(maintain_order=True)


def goodbooks_resolve_input(books: pl.DataFrame) -> pl.DataFrame:
    """Prepare goodbooks identifiers for the shared resolver."""
    isbn = _text(books, "isbn").map_elements(goodbooks_isbn, return_dtype=pl.String)
    return books.select(
        pl.col("book_id").cast(pl.String).alias("src_id"),
        _strings(isbn).alias("isbns"),
        _strings(_text(books, "goodreads_book_id"), _text(books, "best_book_id")).alias(
            "gr_book_ids"
        ),
        _text(books, "work_id").alias("gr_work_id"),
        pl.coalesce(_text(books, "original_title"), _text(books, "title")).alias("title"),
        _text(books, "authors").str.split(",").list.first().str.strip_chars().alias("author"),
    )


def ucsd_resolve_input(books: pl.DataFrame) -> pl.DataFrame:
    """Prepare UCSD identifiers. Raw author records contain IDs only."""
    book_id = _text(books, "book_id")
    return books.select(
        book_id.alias("src_id"),
        _strings(_text(books, "isbn13"), _text(books, "isbn")).alias("isbns"),
        _strings(book_id, _text(books, "best_book_id")).alias("gr_book_ids"),
        _text(books, "work_id").alias("gr_work_id"),
        pl.coalesce(_text(books, "title_without_series"), _text(books, "title")).alias("title"),
        _text(books, "author").alias("author"),
    )


def _source(raw: Path | None, name: str, filename: str) -> Path:
    if raw is None:
        return raw_path(name, filename) if name == "goodbooks-10k" else raw_path(name)
    return Path(raw) / name / filename


def _resolve_file(resolve_dir: Path | None, name: str) -> Path:
    directory = PROC / "resolve" if resolve_dir is None else Path(resolve_dir)
    return directory / f"{name}.parquet"


def _report(source: str, rows_in: int, counts: dict[str, int]) -> MatchReport:
    matched = sum(counts.values())
    return MatchReport(
        source, rows_in, matched, counts.get("isbn", 0), counts.get("goodreads", 0),
        counts.get("wikidata", 0), counts.get("title_author", 0), rows_in - matched,
    )


def _typed(frame: pl.LazyFrame) -> pl.LazyFrame:
    return frame.select(pl.col(name).cast(dtype) for name, dtype in _SCHEMA.items())


def _stage_goodbooks(cat, raw, resolve_dir, directory: Path):
    ratings = directory / "ratings.parquet"
    mapped = directory / "gb-mapped.parquet"
    events = directory / "gb-events.parquet"
    # The CSV scanner attaches the physical index before any predicate or join.
    pl.scan_csv(
        _source(raw, "goodbooks-10k", "ratings.csv"), infer_schema=False, row_index_name="seq"
    ).select(
        pl.col("user_id").cast(pl.Int32).alias("uid"), pl.col("book_id").alias("src_id"),
        pl.col("rating").cast(pl.Int8), pl.col("seq").cast(pl.Int64),
    ).sink_parquet(ratings)
    to_read = _literal(_source(raw, "goodbooks-10k", "to_read.csv"))
    mapping = _literal(_resolve_file(resolve_dir, "goodbooks"))
    with _database(directory, 4, "8GB") as db:
        db.read_parquet(str(ratings)).create_view("ratings")
        runs, users, share = db.execute("""
            WITH adjacent AS (SELECT uid, lag(uid) OVER (ORDER BY seq) AS prev FROM ratings)
            SELECT count(*) FILTER (WHERE uid IS DISTINCT FROM prev), count(DISTINCT uid),
                   coalesce(avg((uid>=prev)::INT),1) FROM adjacent
        """).fetchall()[0]
        ratio = runs / users if users else 0.0
        order = dict(
            runs=runs, users=users, runs_per_user=ratio, nondecreasing_share=share,
            order_checked=ratio >= 1.5,
        )
        db.register("cat_items", cat.select("work", "id"))
        _copy_parquet(db, f"""
            WITH inputs AS (
                SELECT *, 'read' AS shelf, seq AS pos FROM ratings
                UNION ALL
                SELECT user_id::INT,book_id,0::TINYINT,-1::BIGINT,'to_read',ordinality
                FROM read_csv({to_read},header=true,all_varchar=true) WITH ORDINALITY
            )
            SELECT uid AS "user",id AS item,rating,shelf,NULL::TIMESTAMP AS ts,seq,pos,how
            FROM inputs LEFT JOIN read_parquet({mapping}) USING(src_id)
            LEFT JOIN cat_items USING(work)
        """, mapped)
        db.read_parquet(str(mapped)).create_view("mapped_events")
        groups = dict(db.execute("""
            SELECT CASE WHEN item IS NOT NULL THEN how END,count(*) FROM mapped_events GROUP BY 1
        """).fetchall())
        report = _report("goodbooks", sum(groups.values()), {k: n for k, n in groups.items() if k})
        # Preserve dated repeats across potential split cuts. Within each side, descending seq
        # puts every rating ahead of every undated shelf entry.
        _copy_parquet(db, """
            SELECT "user",item,rating,shelf,ts,seq FROM mapped_events WHERE item IS NOT NULL
            QUALIFY row_number() OVER (PARTITION BY "user",item,seq ORDER BY pos DESC)=1
            ORDER BY seq<0,pos
        """, events)
    ratings.unlink()
    mapped.unlink()
    return _typed(pl.scan_parquet(events)), report, order


def load_goodbooks(
    cat: pl.DataFrame, *, raw: Path | None = None, resolve_dir: Path | None = None
) -> tuple[pl.DataFrame, MatchReport]:
    with TemporaryDirectory() as scratch:
        rows, report, _ = _stage_goodbooks(cat, raw, resolve_dir, Path(scratch))
        return rows.collect(engine="streaming"), report


def _stage_lists(cat: pl.DataFrame, directory: Path, temp: Path, output: Path) -> dict[str, int]:
    with _database(temp, 4, "8GB") as db:
        _canonical_keys(db, directory)
        for table in ("lists", "editions"):
            db.read_parquet(str(directory / f"{table}.parquet")).create_view(table)
        db.register("cat_items", cat.select("work", "id"))
        merges = directory.parent / "index" / "merged.parquet"
        if merges.exists():
            db.read_parquet(str(merges)).create_view("merged")
        else:
            db.execute("CREATE VIEW merged AS SELECT NULL::VARCHAR AS work,NULL::VARCHAR AS kept")
        db.execute("""
            CREATE TEMP TABLE seeds AS
            WITH raw AS (SELECT list_id,unnest(seeds) AS seed FROM lists),
            keys AS (
                SELECT list_id,seed,coalesce(dst,seed) AS k FROM raw LEFT JOIN canonical_keys
                ON seed=src WHERE seed IS NOT NULL
            ), works AS (
                SELECT list_id,seed,coalesce(e.work,CASE WHEN ends_with(k,'W') THEN k END) AS w
                FROM keys LEFT JOIN editions e ON k=e.edition
            )
            SELECT list_id,seed,coalesce(m.kept,r.dst,w) AS work FROM works
            LEFT JOIN canonical_keys r ON w=r.src LEFT JOIN merged m ON coalesce(r.dst,w)=m.work
        """)
        _copy_parquet(db, """
            WITH items AS (
                SELECT DISTINCT list_id,id FROM seeds JOIN cat_items USING(work)
            ), kept AS (SELECT * FROM items QUALIFY count(*) OVER (PARTITION BY list_id)>=2)
            SELECT (dense_rank() OVER (ORDER BY list_id)-1)::INT AS basket,id::INT AS item
            FROM kept ORDER BY basket,item
        """, output)
        n_lists = db.execute("SELECT count(*) FROM lists").fetchall()[0][0]
        n_seeds, n_editions = db.execute("""
            SELECT count(*),count(*) FILTER (WHERE ends_with(seed,'M') AND work IS NOT NULL)
            FROM seeds
        """).fetchall()[0]
        kept = db.execute(
            "SELECT count(DISTINCT basket) FROM read_parquet(?)", [str(output)]
        ).fetchall()[0][0]
    return dict(lists_in=n_lists, seeds_in=n_seeds, edition_seeds_mapped=n_editions, baskets_kept=kept)


def load_ol_lists(
    cat: pl.DataFrame, *, ol_dir: Path | None = None
) -> tuple[pl.DataFrame, dict[str, int]]:
    with TemporaryDirectory() as scratch:
        temp = Path(scratch)
        output = temp / "baskets.parquet"
        report = _stage_lists(cat, ol_dir or PROC / "ol", temp, output)
        return pl.read_parquet(output), report


def _stage_ucsd(
    cat: pl.DataFrame,
    raw: Path | None,
    resolve_dir: Path | None,
    con: duckdb.DuckDBPyConnection | None,
    directory: Path,
) -> tuple[pl.LazyFrame, MatchReport, dict[str, int]]:
    source = _literal(_source(raw, "ucsd-interactions-dated", _UCSD_FILE))
    mapping = _literal(_resolve_file(resolve_dir, "ucsd"))
    parsed = directory / "parsed.parquet"
    latest = directory / "latest.parquet"
    mapped = directory / "mapped.parquet"
    result = directory / "events.parquet"
    fmt = "'%a %b %d %H:%M:%S %z %Y'"
    connection = (
        _database(directory, 4, "8GB") if con is None else closing(con.cursor())
    )
    with connection as db:
        db.register("catalogue_items", cat.select("work", "id"))
        raw_rows = _copy_parquet(db, f"""
            SELECT user_id,book_id,coalesce(rating,0)::TINYINT AS rating,
                   CASE WHEN is_read OR rating>0 THEN 'read'
                        WHEN nullif(trim(started_at),'') IS NOT NULL THEN 'current'
                        ELSE 'to_read' END AS shelf,
                   try_strptime(date_updated,{fmt}) AT TIME ZONE 'UTC' AS updated,
                   date_added
            FROM read_json({source},format='newline_delimited',columns={{
                user_id:'VARCHAR',book_id:'VARCHAR',is_read:'BOOLEAN',rating:'INTEGER',
                date_added:'VARCHAR',date_updated:'VARCHAR',started_at:'VARCHAR'
            }})
        """, parsed)
        unique_rows = _copy_parquet(db, f"""
            SELECT * FROM read_parquet({_literal(parsed)})
            QUALIFY row_number() OVER (
                PARTITION BY user_id,book_id ORDER BY updated DESC NULLS LAST,
                try_strptime(date_added,{fmt}) DESC NULLS LAST,rating DESC,shelf
            )=1
        """, latest)
        parsed.unlink()
        _copy_parquet(db, f"""
            SELECT l.user_id,l.book_id,l.rating,l.shelf,
                   coalesce(l.updated,try_strptime(l.date_added,{fmt}) AT TIME ZONE 'UTC') AS ts,
                   c.id AS item,r.how
            FROM read_parquet({_literal(latest)}) l
            LEFT JOIN read_parquet({mapping}) r ON l.book_id=r.src_id
            LEFT JOIN catalogue_items c ON r.work=c.work
        """, mapped)
        latest.unlink()
        groups = db.execute("""
            SELECT ts IS NULL,CASE WHEN item IS NOT NULL THEN how END,count(*)
            FROM read_parquet(?) GROUP BY 1,2
        """, [str(mapped)]).fetchall()
        invalid = sum(n for bad, _, n in groups if bad)
        counts = {how: n for bad, how, n in groups if not bad and how}
        report = _report("ucsd", unique_rows - invalid, counts)
        _copy_parquet(db, f"""
            SELECT (dense_rank() OVER (ORDER BY user_id)-1)::INT AS "user",
                   item::INT AS item,rating,shelf,ts,
                   row_number() OVER (ORDER BY ts,user_id,item,book_id) AS seq
            FROM read_parquet({_literal(mapped)}) WHERE ts IS NOT NULL AND item IS NOT NULL
            ORDER BY seq
        """, result)
    mapped.unlink()
    quality = dict(
        raw_rows=raw_rows, invalid_dates=invalid, invalid_date_added=invalid,
        duplicate_rows=raw_rows - unique_rows,
    )
    _LOG.info("UCSD input counts %s", quality)
    return _typed(pl.scan_parquet(result)), report, quality


def load_ucsd(
    cat: pl.DataFrame,
    *,
    raw: Path | None = None,
    resolve_dir: Path | None = None,
    con: duckdb.DuckDBPyConnection | None = None,
) -> tuple[pl.DataFrame, MatchReport]:
    parent = _resolve_file(resolve_dir, "ucsd").parent
    with TemporaryDirectory(dir=parent) as scratch:
        rows, report, _ = _stage_ucsd(cat, raw, resolve_dir, con, Path(scratch))
        return rows.collect(engine="streaming"), report


def _metrics(path: Path, temp: Path) -> dict:
    with _database(temp, 4, "8GB") as db:
        db.read_parquet(str(path)).create_view("events")
        users, items, rows = db.execute("""
            SELECT count(DISTINCT "user"),count(DISTINCT item),count(*) FROM events
        """).fetchall()[0]
        counts = dict(users=users, items=items, rows=rows)
        for column, metric in (("shelf", "by_shelf"), ("rating", "rating_histogram")):
            histogram = db.execute(f"SELECT {column},count(*) FROM events GROUP BY 1").fetchall()
            counts[metric] = {str(k): v for k, v in histogram}
    return counts


def cli_interactions(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak interactions")
    parser.add_argument("--track", choices=("open", "goodreads", "all"), default="all")
    track = parser.parse_args(argv).track
    for selected in (("open", "goodreads") if track == "all" else (track,)):
        if selected == "goodreads":
            needed = (
                raw_path("ucsd-books"), raw_path("ucsd-interactions-dated"),
                _resolve_file(None, "ucsd"),
            )
            missing = [str(p) for p in needed if not p.is_file()]
            if missing:
                message = "Missing Goodreads input: " + ", ".join(missing)
                if track == "all":
                    warnings.warn(message, stacklevel=2)
                    continue
                print(message, file=sys.stderr)
                return 1
        cat = pl.read_parquet(PROC / "catalogue.parquet", columns=["id", "work"])
        run = start_run("data", selected, "interactions", "data", {"track": selected})
        reports = {}
        counts = {}
        with TemporaryDirectory(dir=PROC) as scratch:
            directory = Path(scratch)
            output = directory / f"interactions-{selected}.parquet"
            with TemporaryDirectory(dir=directory) as stage:
                temp = Path(stage)
                if selected == "open":
                    rows, report, order = _stage_goodbooks(cat, None, None, temp)
                    rows.sink_parquet(output)
                    (directory / "order-open.json").write_text(
                        json.dumps(order, sort_keys=True) + "\n", encoding="utf-8"
                    )
                    list_report = _stage_lists(cat, PROC / "ol", temp, directory / "baskets.parquet")
                    reports["ol-lists"] = counts["lists"] = list_report
                    books = pl.read_parquet(_resolve_file(None, "goodbooks"), columns=["work"])
                    counts["books_in"] = books.height
                    counts["books_matched"] = books.join(cat, on="work", how="semi").height
                else:
                    rows, report, quality = _stage_ucsd(cat, None, None, None, temp)
                    rows.sink_parquet(output)
                    counts.update(quality)
                counts.update(_metrics(output, temp))
            reports[report.source] = report.to_dict()
            for source, data in reports.items():
                (directory / f"match-{source}.json").write_text(
                    json.dumps(data, sort_keys=True, indent=2) + "\n", encoding="utf-8"
                )
            for path in sorted(directory.iterdir()):
                path.replace(PROC / path.name)
        run.log(**counts, match_report=reports[report.source])
        run.finish()
    return 0
