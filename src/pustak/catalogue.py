from __future__ import annotations

import argparse
import re
import tempfile
import tomllib
import unicodedata
import warnings
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path

import duckdb
import polars as pl

from pustak import fetch, ol, resolve, wikidata
from pustak.interactions import goodbooks_resolve_input
from pustak.paths import CONFIG, PROC
from pustak.runs import start_run
from pustak.text import clean_description, clean_subjects

COUNTS = ("pop_ratings", "pop_readlog", "pop_lists", "pop_ucsd")
STRINGS = pl.List(pl.String)
IDS = pl.List(pl.Int64)
SCHEMA = {
    "id": pl.Int32, "work": pl.String, "title": pl.String, "subtitle": pl.String,
    "authors": STRINGS, "author_keys": STRINGS, "year": pl.Int16, "langs": STRINGS,
    "subjects": STRINGS, "genres": STRINGS, "series": pl.String, "cover_id": pl.Int64,
    "description": pl.String, "isbn13": STRINGS, "goodreads_ids": IDS, "goodreads_work_ids": IDS,
    "wikidata": pl.String, "wikipedia_en": pl.String,
    **dict.fromkeys(COUNTS, pl.Int32), "south_asian": pl.Boolean,
}
_YEAR = re.compile(r"(?<!\d)(\d{4})(?!\d)")


@dataclass
class CatalogueConfig:
    n_target: int = 100_000
    south_asian_cap: int = 5000
    south_asian_langs: list[str] = field(default_factory=lambda: ["nep", "hin", "san", "mai", "new"])
    south_asian_subjects: list[str] = field(default_factory=lambda: ["nepal"])
    min_title_len: int = 1
    seed: int = 20261217
    force_stage: bool = False
    skip_wikidata: bool = False

    @classmethod
    def load(cls, path: Path = CONFIG / "catalogue.toml") -> CatalogueConfig:
        with path.open("rb") as stream:
            return cls(**tomllib.load(stream))


@dataclass(frozen=True)
class CatalogueStats:
    n: int
    south_asian: int
    share_with_cover: float
    share_with_description: float
    share_with_author: float
    duplicates_found: int
    duplicates_merged: int
    empty_titles: int
    markup_only_descriptions: int
    invalid_covers: int
    encoding_errors: int


def _select(db, cfg: CatalogueConfig, limit: int) -> pl.DataFrame:
    if min(cfg.n_target, cfg.south_asian_cap, cfg.min_title_len) < 0:
        raise ValueError("Catalogue limits must be nonnegative")
    required = db.execute("SELECT count(*) FROM candidates WHERE goodbooks").fetchall()[0][0]
    if required > cfg.n_target:
        raise ValueError(f"{required} goodbooks works exceed n_target={cfg.n_target}")
    ranks = []
    for col in ("ucsd", "lists", "activity"):
        # Positive counts use average ranks within their positive population.
        ranks.append(f"""
            CASE WHEN {col}>0 THEN (
                rank() OVER (PARTITION BY {col}>0 ORDER BY {col})
                + (count(*) OVER (PARTITION BY {col})-1)*0.5
            ) / count(*) OVER (PARTITION BY {col}>0) ELSE 0 END
        """)
    return db.sql(f"""
        WITH pool AS (
            SELECT *, coalesce(pop_ucsd,0) AS ucsd, coalesce(pop_lists,0) AS lists,
                   coalesce(pop_ratings,0)+coalesce(pop_readlog,0) AS activity,
                   NOT goodbooks AND south_asian AND has_metadata AS shelf
            FROM candidates WHERE goodbooks OR title_len>={max(cfg.min_title_len, 1)}
        ), ranked AS (
            SELECT * EXCLUDE(ucsd,lists,activity), {' + '.join(ranks)} AS combined_rank FROM pool
        ), numbered AS (
            SELECT *,row_number() OVER (PARTITION BY shelf ORDER BY combined_rank DESC,work) AS pos
            FROM ranked
        )
        SELECT * EXCLUDE(shelf,pos) FROM numbered
        ORDER BY CASE WHEN goodbooks THEN 0 WHEN shelf AND pos<={cfg.south_asian_cap}
                      THEN 1 ELSE 2 END, combined_rank DESC,work LIMIT {limit}
    """).pl()


def select_works(candidates: pl.DataFrame, cfg: CatalogueConfig) -> pl.DataFrame:
    with duckdb.connect() as db:
        db.register("candidates", candidates)
        return _select(db, cfg, cfg.n_target)


def _year(value: str | None) -> int | None:
    return next((int(y) for y in _YEAR.findall(value or "") if 1000 <= int(y) <= 2030), None)


def _inline(value: str | None) -> str:
    return " ".join(clean_description(value).split())


def _goodbooks(path: Path) -> pl.DataFrame:
    return goodbooks_resolve_input(pl.read_csv(path, infer_schema=False))


def _atomic(frame: pl.DataFrame, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        tmp = Path(stream.name)
    try:
        frame.write_parquet(tmp)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def choose_covers(proc: Path = PROC) -> Path:
    """Build the export cover cache from staged Open Library records."""
    catalogue = proc / "catalogue.parquet"
    directory = proc / "ol"
    editions = directory / "editions.parquet"
    works = directory / "works.parquet"
    out = proc / "covers-choice.parquet"
    config = {"catalogue": str(catalogue), "editions": str(editions), "work_covers": works.is_file()}
    with start_run("data", "shared", "covers-choice", "data", config) as run:
        with tempfile.TemporaryDirectory(dir=proc) as scratch:
            temp = Path(scratch)
            with duckdb.connect(config={"memory_limit": "3GB", "threads": "2"}) as db:
                db.execute("SET preserve_insertion_order = false")
                db.execute(f"SET temp_directory = {ol._literal(temp / 'spill')}")
                db.execute(f"""
                    CREATE TEMP TABLE selected AS
                    SELECT id, work, CASE WHEN cover_id > 0 THEN cover_id END AS original
                    FROM read_parquet({ol._literal(catalogue)})
                """)
                db.read_parquet(str(editions)).create_view("editions")
                db.execute("CREATE TEMP TABLE edition_keys AS SELECT work, id FROM selected")
                if (directory / "redirects.parquet").is_file():
                    ol._canonical_keys(db, directory)
                    db.execute("""
                        INSERT INTO edition_keys
                        SELECT r.src, s.id FROM canonical_keys r JOIN selected s ON r.dst = s.work
                        WHERE r.src <> r.dst
                    """)
                work_candidates = ""
                if works.is_file():
                    db.read_parquet(str(works)).create_view("works")
                    work_candidates = """
                        UNION ALL
                        SELECT id, unnest(covers), false, 0, NULL, 'work'
                        FROM works JOIN selected USING (work)
                    """
                count = ol._copy_parquet(db, f"""
                    WITH edition_rows AS (
                        SELECT id, edition, unnest(list_distinct(covers)) AS cover_id,
                               coalesce(list_contains(langs, 'eng'), false) AS english,
                               list_filter(regexp_extract_all(publish_date, '[0-9]+'),
                                   lambda y: length(y) = 4 AND y BETWEEN '1000' AND '2030'
                               )[1]::SMALLINT AS published
                        FROM editions JOIN edition_keys USING (work)
                    ), candidates AS (
                        SELECT id, cover_id, bool_or(english) AS english,
                               count(DISTINCT edition) AS uses, max(published) AS latest,
                               CASE WHEN bool_or(english) THEN 'english_edition'
                                    ELSE 'edition' END AS source
                        FROM edition_rows WHERE cover_id > 0 GROUP BY id, cover_id
                        {work_candidates}
                    ), eligible AS (
                        SELECT * FROM candidates WHERE cover_id > 0
                        UNION ALL
                        SELECT id, original, false, 0, NULL,
                               CASE WHEN original IS NULL THEN 'missing' ELSE 'catalogue' END
                        FROM selected
                    )
                    SELECT id, cover_id, source FROM eligible JOIN selected USING (id)
                    QUALIFY row_number() OVER (
                        PARTITION BY id ORDER BY english DESC, uses DESC, latest DESC NULLS LAST,
                        coalesce(cover_id = original, false) DESC, cover_id ASC NULLS LAST, source
                    ) = 1
                    ORDER BY id
                """, temp / out.name)
            (temp / out.name).replace(out)
        run.log(rows=count)
    return out


def _sources(db, temp: Path, index: resolve.WorkIndex, ucsd_counts):
    index.register(db)
    resolve._functions(db)
    books = _goodbooks(fetch.raw_path("goodbooks-10k", "books.csv"))
    db.register("gb_input", books.with_row_index("rid"))
    reports = {}
    sources = {"goodbooks": "gb_input"}
    path = fetch.raw_path("ucsd-books")
    if path.is_file():
        inputs = temp / "ucsd-input.parquet"
        ol._copy_parquet(db, f"""
            SELECT row_number() OVER () AS rid, book_id AS src_id,
                   list_filter([isbn,isbn13], lambda x: coalesce(x,'')<>'') AS isbns,
                   [book_id] AS gr_book_ids, work_id AS gr_work_id, title_without_series AS title,
                   NULL::VARCHAR AS author
            FROM read_json({ol._literal(path)}, format='newline_delimited', columns={{
                'book_id':'VARCHAR','work_id':'VARCHAR','isbn':'VARCHAR',
                'isbn13':'VARCHAR','title_without_series':'VARCHAR'}})
        """, inputs)
        db.read_parquet(str(inputs)).create_view("ucsd_input")
        sources["ucsd"] = "ucsd_input"
    else:
        warnings.warn("UCSD book metadata is absent. Skipping UCSD book resolution.", stacklevel=2)
    for source, relation in sources.items():
        dest = temp / f"{source}.parquet"
        reports[source] = resolve._resolve_table(db, relation, source, dest).to_dict()
        db.read_parquet(str(dest)).create_view(f"mapped_{source}")
    db.execute("""
        CREATE TEMP VIEW gb AS SELECT m.work,b.* FROM mapped_goodbooks m
        JOIN gb_input b USING(src_id) WHERE m.work IS NOT NULL
    """)
    db.execute("""
        CREATE TEMP TABLE goodbooks_keys AS
        SELECT work,first(nullif(trim(title),'') ORDER BY src_id)
            FILTER (WHERE nullif(trim(title),'') IS NOT NULL) AS fallback
        FROM gb GROUP BY work
    """)
    if ucsd_counts is None:
        events = fetch.raw_path("ucsd-interactions-dated")
        if "ucsd" in sources and events.is_file():
            db.execute(f"""
                CREATE TEMP TABLE u_counts AS SELECT book_id,count(*) AS pop_ucsd
                FROM read_json({ol._literal(events)},format='newline_delimited',
                               columns={{'book_id':'VARCHAR'}}) GROUP BY book_id
            """)
        else:
            if "ucsd" in sources:
                warnings.warn("UCSD interactions are absent. Using zero counts.", stacklevel=2)
            ucsd_counts = pl.DataFrame(schema={"work": pl.String, "pop_ucsd": pl.Int64})
    if ucsd_counts is not None:
        db.register("u_counts", ucsd_counts)
    if ucsd_counts is not None and "work" in ucsd_counts.columns:
        rows = "SELECT work,pop_ucsd FROM u_counts"
    else:
        rows = """
            SELECT work,pop_ucsd FROM u_counts JOIN mapped_ucsd ON src_id=cast(book_id AS VARCHAR)
            WHERE work IS NOT NULL
        """
    db.execute(f"""
        CREATE TEMP TABLE ucsd_pop AS SELECT work,sum(pop_ucsd)::BIGINT AS pop_ucsd
        FROM ({rows}) u GROUP BY work
    """)
    return reports


def _setup_views(db, directory: Path, cfg: CatalogueConfig) -> None:
    for table in ("works", "editions", "authors", "lists", "ratings", "readlog"):
        db.read_parquet(str(directory / f"{table}.parquet")).create_view(f"raw_{table}")
    ol._canonical_keys(db, directory)
    for table in ("editions", "ratings", "readlog"):
        db.execute(f"""
            CREATE VIEW {table} AS SELECT t.* REPLACE (coalesce(r.dst,t.work) AS work)
            FROM raw_{table} t LEFT JOIN canonical_keys r ON r.src=t.work
        """)
    db.execute("""
        CREATE VIEW list_works AS
        WITH seeds AS (SELECT list_id,unnest(seeds) AS seed FROM raw_lists),
        resolved AS (
            SELECT DISTINCT list_id,coalesce(dst,seed) AS seed
            FROM seeds LEFT JOIN canonical_keys ON src=seed
        )
        SELECT DISTINCT list_id,coalesce(e.work,s.seed) AS work FROM resolved s
        LEFT JOIN editions e ON e.edition=s.seed
        WHERE ends_with(s.seed,'W') OR e.work IS NOT NULL
    """)
    db.create_function("plain_text", clean_description, ["VARCHAR"], "VARCHAR")
    db.create_function("plain_title", _inline, ["VARCHAR"], "VARCHAR")
    db.register("shelf_languages", pl.DataFrame(
        {"code": cfg.south_asian_langs}, schema={"code": pl.String}
    ))
    db.register("shelf_terms", pl.DataFrame(
        {"term": [v.casefold() for v in cfg.south_asian_subjects if v]}, schema={"term": pl.String}
    ))


def _candidates(db, path: Path) -> None:
    ol._copy_parquet(db, r"""
        WITH ed AS (
            -- A work belongs to the South Asian shelf by language only when at least half of
            -- its language-tagged editions are in a shelf language (translations of a global
            -- bestseller into Hindi or Nepali do not count).
            SELECT work,
                   coalesce(
                       count(*) FILTER (WHERE list_has_any(langs,(SELECT list(code) FROM shelf_languages)))
                       >= greatest(1, 0.5 * count(*) FILTER (WHERE len(langs)>0)),
                       false
                   ) AS shelf_lang,
                   bool_or(list_max(covers)>0) AS cover
            FROM editions
            GROUP BY work
        ), basic AS (
            SELECT w.work,
                   length(CASE WHEN regexp_matches(title,'[<&*_\[\]#>()`-]')
                               THEN plain_title(title) ELSE trim(title) END) AS title_len,
                   coalesce(ed.shelf_lang,false) OR EXISTS (
                       SELECT 1 FROM unnest(w.subjects) s(subject), shelf_terms t
                       WHERE contains(lower(s.subject),t.term)
                   ) OR EXISTS (
                       SELECT 1 FROM unnest(w.subject_places) s(place), shelf_terms t
                       WHERE contains(lower(s.place),t.term)
                   ) AS south_asian,
                   coalesce(list_max(w.covers)>0,false) OR coalesce(ed.cover,false) AS cover,
                   w.description
            FROM raw_works w LEFT JOIN ed USING(work)
            ANTI JOIN canonical_keys r ON w.work=r.src AND r.src<>r.dst
        )
        SELECT b.work,coalesce(title_len,0) AS title_len,south_asian,
               CASE WHEN cover THEN true WHEN south_asian
                    THEN coalesce(plain_text(description)<>'',false) ELSE false END AS has_metadata,
               g.work IS NOT NULL AS goodbooks,
               coalesce(rr.n,0) AS pop_ratings,coalesce(rl.n,0) AS pop_readlog,
               coalesce(ls.n,0) AS pop_lists,coalesce(u.pop_ucsd,0) AS pop_ucsd
        FROM basic b LEFT JOIN goodbooks_keys g USING(work)
        LEFT JOIN (SELECT work,count(*) AS n FROM ratings GROUP BY work) rr USING(work)
        LEFT JOIN (SELECT work,count(*) AS n FROM readlog GROUP BY work) rl USING(work)
        LEFT JOIN (SELECT work,count(*) AS n FROM list_works GROUP BY work) ls USING(work)
        LEFT JOIN ucsd_pop u USING(work)
    """, path)
    db.read_parquet(str(path)).create_view("candidates")


def _identifier_rows(db, key: str):
    # Prefer index winners even when a goodbooks row matched through a different identifier.
    if key == "isbn13":
        query = "SELECT isbn13 AS id,work FROM idx_isbn13"
    else:
        col = "unnest(gr_book_ids)" if key == "gr_book" else "gr_work_id"
        query = f"""
            SELECT {key} AS id,work FROM idx_{key}
            UNION ALL
            SELECT id,min(work) AS work FROM (SELECT {col} AS id,work FROM gb) extra
            ANTI JOIN idx_{key} i ON i.{key}=extra.id GROUP BY id
        """
    cursor = db.execute(f"SELECT work,id FROM ({query}) ids SEMI JOIN selected_keys USING(work)")
    while batch := cursor.fetchmany(8192):
        yield from batch


def _selected_rows(db, selected: pl.DataFrame):
    db.register("selected_keys", selected.select("work"))
    rows = db.sql("""
        SELECT w.*,g.fallback FROM raw_works w SEMI JOIN selected_keys USING(work)
        LEFT JOIN goodbooks_keys g USING(work)
    """).pl()
    names = {
        key: (canonical, (name or "").strip())
        for key, canonical, name in db.execute("""
            WITH wanted AS (
                SELECT DISTINCT unnest(w.author_keys) AS k FROM raw_works w
                SEMI JOIN selected_keys USING(work)
            )
            SELECT k,coalesce(r.dst,k),a.name FROM wanted
            LEFT JOIN canonical_keys r ON k=r.src LEFT JOIN raw_authors a ON a.author=coalesce(dst,k)
        """).fetchall()
    }
    quality = dict(invalid_covers=0, markup_only_descriptions=0, encoding_errors=0)
    details = {}
    for row in rows.iter_rows(named=True):
        description = clean_description(row["description"])
        quality["markup_only_descriptions"] += bool(
            (row["description"] or "").strip() and not description
        )
        covers = [c for c in row["covers"] or [] if c is not None]
        quality["invalid_covers"] += sum(c <= 0 for c in covers)
        authors = [names[k] for k in row["author_keys"] or [] if k]
        text = [
            row["title"], row["subtitle"], row["description"], *(name for _, name in authors),
            *(row["subjects"] or []), *(row["subject_places"] or []),
        ]
        quality["encoding_errors"] += any("\ufffd" in (v or "") for v in text)
        title = row["title"] if _inline(row["title"]) else row["fallback"]
        full = " ".join(filter(None, (title, row["subtitle"])))
        details[row["work"]] = dict(
            work=row["work"], title=_inline(title), subtitle=_inline(row["subtitle"]) or None,
            full_title=" ".join(unicodedata.normalize("NFKC", full).lower().split()),
            authors=[name for _, name in authors], author_keys=[k for k, _ in authors],
            subjects=clean_subjects(row["subjects"]), description=description or None,
            cover_id=next((c for c in covers if c > 0), None),
            work_year=_year(row["first_publish_date"]), edition_year=None,
            langs=set(), goodreads_ids=set(), goodreads_work_ids=set(), isbn13=set(),
        )
    editions = db.execute("""
        SELECT work,langs,covers,publish_date FROM editions SEMI JOIN selected_keys USING(work)
        ORDER BY work,edition
    """)
    while batch := editions.fetchmany(8192):
        for work, langs, covers, date in batch:
            entry = details[work]
            entry["langs"].update(v.strip() for v in langs or [] if v and v.strip())
            for c in covers or []:
                if c is not None and c <= 0:
                    quality["invalid_covers"] += 1
                elif c and entry["cover_id"] is None:
                    entry["cover_id"] = c
            y = _year(date)
            if y and (entry["edition_year"] is None or y < entry["edition_year"]):
                entry["edition_year"] = y
    for key, field_name in (
        ("isbn13", "isbn13"), ("gr_book", "goodreads_ids"), ("gr_work", "goodreads_work_ids")
    ):
        for work, value in _identifier_rows(db, key):
            if key == "isbn13":
                if normalized := resolve.normalize_isbn(value):
                    details[work][field_name].add(normalized)
            elif value and re.fullmatch(r"[0-9]{1,19}", value) and 0 < int(value) < 2**63:
                details[work][field_name].add(int(value))
    for entry in details.values():
        years = entry.pop("work_year"), entry.pop("edition_year")
        entry["year"] = years[0] or years[1]
        for name in ("isbn13", "goodreads_ids", "goodreads_work_ids", "langs"):
            entry[name] = sorted(entry[name])
    schema = {k: SCHEMA[k] for k in (
        "work", "title", "subtitle", "authors", "author_keys", "subjects", "description",
        "cover_id", "langs", "goodreads_ids", "goodreads_work_ids", "isbn13", "year",
    )}
    meta = pl.DataFrame(list(details.values()), schema=schema | {"full_title": pl.String})
    return selected.join(meta, on="work", maintain_order="left"), quality


def _enrich(db, directory: Path, selected: pl.DataFrame, skip: bool) -> pl.DataFrame:
    wd = pl.DataFrame(schema={
        "qid": pl.String, "ol_ids": STRINGS, "genres": STRINGS, "series": STRINGS,
        "gr_work_ids": STRINGS, "isbn13": STRINGS, "enwiki": pl.String,
    })
    labels = pl.DataFrame(schema=wikidata.LABEL_SCHEMA)
    if not skip:
        db.read_parquet(str(directory / "wikidata.parquet")).create_view("raw_wikidata")
        wd = db.sql("""
            WITH items AS (
                SELECT qid,unnest(ol_ids) AS k,genres,series,enwiki FROM raw_wikidata
            ), resolved AS (
                SELECT items.*,coalesce(dst,k) AS work FROM items
                LEFT JOIN canonical_keys ON src=k
            )
            SELECT qid,[work] AS ol_ids,genres,series,enwiki,
                   []::VARCHAR[] AS gr_work_ids,[]::VARCHAR[] AS isbn13
            FROM resolved SEMI JOIN selected_keys USING(work)
        """).pl()
        items = wd.select(pl.concat_list(
            pl.col("genres").fill_null([]), pl.col("series").fill_null([]).list.head(1)
        ).alias("item")).explode("item").drop_nulls()
        labels = wikidata.genre_labels(items["item"].unique().to_list())
    return wikidata.enrich(selected, wd, labels)


def _merge(rows: pl.DataFrame):
    winners = {}
    pairs = []
    unique = []
    for row in rows.iter_rows(named=True):
        key = (row["full_title"], next(iter(row["author_keys"]), None))
        winner = winners.get(key) if all(key) else None
        if winner is None:
            winners[key] = row
            row["id"] = len(unique)
            unique.append(row)
            continue
        pairs.append((row["work"], winner["work"]))
        for count in COUNTS:
            winner[count] += row[count]
        for name in ("isbn13", "goodreads_ids", "goodreads_work_ids", "langs", "genre_qids"):
            winner[name] = sorted(set(winner[name]).union(row[name]))
        winner["south_asian"] |= row["south_asian"]
    merged = pl.DataFrame(pairs, schema={"work": pl.String, "kept": pl.String}, orient="row")
    catalogue = pl.DataFrame(unique, schema=SCHEMA)
    genres = pl.DataFrame(unique, schema={"work": pl.String, "genre_qids": STRINGS})
    return catalogue, merged, genres


def _remap(db, table: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as directory:
        path = Path(directory) / dest.name
        ol._copy_parquet(db, f"""
            SELECT t.* REPLACE (coalesce(m.kept,t.work) AS work)
            FROM {table} t LEFT JOIN merged_keys m ON m.work=t.work
        """, path)
        path.replace(dest)


def build_catalogue(
    cfg: CatalogueConfig,
    *,
    ol_dir: Path = PROC / "ol",
    resolve_dir: Path = PROC / "resolve",
    out: Path = PROC / "catalogue.parquet",
    ucsd_counts: pl.DataFrame | None = None,
) -> CatalogueStats:
    config = asdict(cfg)
    run = start_run("data", "shared", "catalogue", "data", config, seeds={"catalogue": cfg.seed})
    ol.stage_dumps(out=ol_dir, force=cfg.force_stage)
    index_dir = ol_dir.parent / "index"
    index = resolve.build_index(ol=ol_dir, out=index_dir)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as scratch:
        temp = Path(scratch)
        with ol._database(temp, 4, "10GB") as db:
            reports = _sources(db, temp, index, ucsd_counts)
            _setup_views(db, ol_dir, cfg)
            _candidates(db, temp / "candidates.parquet")
            empty_titles = db.execute("SELECT count(*) FROM candidates WHERE title_len=0").fetchall()[0]
            selected = _select(db, cfg, cfg.n_target * 11 // 10)
            rows, quality = _selected_rows(db, selected)
            rows = _enrich(db, ol_dir, rows, cfg.skip_wikidata)
            catalogue, merged, genres = _merge(rows)
            catalogue = catalogue.head(cfg.n_target)
            genres = genres.head(cfg.n_target)
            db.register("merged_keys", merged)
            for source in reports:
                _remap(db, f"mapped_{source}", resolve_dir / f"{source}.parquet")
            if "ucsd" not in reports:
                (resolve_dir / "ucsd.parquet").unlink(missing_ok=True)
            if merged.height:
                for key in resolve.KEYS:
                    _remap(db, f"idx_{key}", index_dir / f"{key}.parquet")
            _atomic(merged, index_dir / "merged.parquet")
            total_ucsd = db.execute("SELECT coalesce(sum(pop_ucsd),0) FROM ucsd_pop").fetchall()[0][0]
    _atomic(catalogue, out)
    if out.name == "catalogue.parquet":
        (out.parent / "covers-choice.parquet").unlink(missing_ok=True)
    n = catalogue.height
    stats = CatalogueStats(
        n=n, south_asian=catalogue["south_asian"].sum(),
        share_with_cover=catalogue["cover_id"].count() / max(n, 1),
        share_with_description=catalogue["description"].count() / max(n, 1),
        share_with_author=catalogue.select(
            pl.col("authors").list.eval(pl.element() != "").list.any().sum()
        ).item() / max(n, 1),
        duplicates_found=merged.height, duplicates_merged=merged.height,
        empty_titles=empty_titles[0], **quality,
    )
    run.log(**asdict(stats), ucsd_outside_catalogue=total_ucsd - catalogue["pop_ucsd"].sum())
    run.save_table("merged", merged)
    run.save_table("genre_qids", genres)
    run.save_table("matches", pl.DataFrame(list(reports.values())))
    run.finish()
    return stats


def _catalogue_isbns(
    works: list[str], existing: pl.Series, additions: pl.Series
) -> pl.Series:
    candidates = []
    wanted = set()
    for old, extra in zip(existing.to_list(), additions.to_list(), strict=True):
        values = dict.fromkeys(
            isbn for raw in (*(old or ()), *(extra or ())) if (isbn := resolve.normalize_isbn(raw))
        )
        candidates.append(list(values))
        wanted.update(values)
    owners = {}
    if wanted:
        owners = dict(
            pl.scan_parquet(PROC / "index" / "isbn13.parquet")
            .select("isbn13", "work")
            .filter(pl.col("isbn13").is_in(list(wanted)))
            .collect(engine="streaming")
            .iter_rows()
        )
    return pl.Series("isbn13", [
        [isbn for isbn in values if owners.get(isbn, work) == work]
        for work, values in zip(works, candidates, strict=True)
    ], dtype=STRINGS)


def _goodbooks_years() -> pl.DataFrame:
    mapping = PROC / "resolve" / "goodbooks.parquet"
    empty = pl.DataFrame(schema={"work": pl.String, "gb_year": pl.Int16})
    if not mapping.is_file():
        return empty
    path = fetch.raw_path("goodbooks-10k", "books.csv")
    if not path.is_file():
        return empty
    books = pl.scan_csv(path, infer_schema=False)
    if "original_publication_year" not in books.collect_schema():
        return empty
    # The source CSV also spells integer years as decimals, for example 1813.0.
    year = (
        pl.col("original_publication_year").str.strip_chars()
        .str.replace(r"\.0+$", "").cast(pl.Int16, strict=False)
    )
    return (
        books.select(pl.col("book_id").alias("src_id"), year.alias("gb_year"))
        .filter(pl.col("gb_year").is_between(1, 2030))
        .join(
            pl.scan_parquet(mapping).select(pl.col("src_id").cast(pl.String), "work").drop_nulls(),
            on="src_id",
        )
        .group_by("work").agg(pl.col("gb_year").min())
        .collect()
    )


def enrich_catalogue(path: Path = PROC / "catalogue.parquet", *, out: Path | None = None) -> dict:
    path = Path(path)
    dest = path if out is None else Path(out)
    config = {"path": str(path), "out": str(dest)}
    run = start_run("data", "shared", "wikidata-enrich", "data", config)
    catalogue = pl.read_parquet(path)
    works = catalogue["work"].to_list()
    existing_ids = catalogue["goodreads_work_ids"].to_list()
    pairs = [
        (gr, work) for work, ids in zip(works, existing_ids, strict=True) for gr in (ids or [])
    ]
    items = wikidata.work_items(works, pairs)
    items = catalogue.select("work").join(
        items, on="work", how="left", maintain_order="left", validate="m:1"
    )
    qids = items.select(pl.concat_list("genre_qids", "series_qids").alias("qid"))
    labels = wikidata.genre_labels(qids["qid"].explode().drop_nulls().unique().to_list())
    english = dict(labels.filter(pl.col("lang") == "en").select("qid", "label").iter_rows())
    genres = [
        list(dict.fromkeys(english[q] for q in (ids or []) if english.get(q)))
        for ids in items["genre_qids"].to_list()
    ]
    series = [english.get(ids[0]) if ids else None for ids in items["series_qids"].to_list()]
    combined_ids = [
        list(dict.fromkeys((old or []) + (extra or [])))
        for old, extra in zip(existing_ids, items["gr_work_ids"].to_list(), strict=True)
    ]
    existing_year = pl.col("year") if "year" in catalogue.columns else pl.lit(None, dtype=pl.Int16)
    years = (
        catalogue.select("work", existing_year.alias("ol_year"))
        .with_columns(items["wd_year"])
        .join(_goodbooks_years(), on="work", how="left", maintain_order="left", validate="m:1")
        .with_columns(
            pl.when(pl.col("ol_year").is_between(1, 2030)).then(pl.col("ol_year")).alias("ol_year")
        )
        .select(
            pl.coalesce("gb_year", "wd_year", "ol_year").cast(pl.Int16).alias("year"),
            pl.when(pl.col("gb_year").is_not_null()).then(pl.lit("goodbooks"))
            .when(pl.col("wd_year").is_not_null()).then(pl.lit("wikidata"))
            .when(pl.col("ol_year").is_not_null()).then(pl.lit("ol"))
            .otherwise(pl.lit("missing")).alias("source"),
        )
    )
    result = catalogue.with_columns(
        items["qid"].alias("wikidata"),
        items["enwiki"].alias("wikipedia_en"),
        items["genre_qids"],
        pl.Series("genres", genres, dtype=STRINGS),
        pl.Series("series", series, dtype=pl.String),
        pl.Series("goodreads_ids", catalogue["goodreads_ids"]) if False else
        pl.Series("goodreads_work_ids", combined_ids, dtype=IDS),
        _catalogue_isbns(works, catalogue["isbn13"], items["isbn13"]),
        years["year"],
    )
    if "subjects" in catalogue.columns:
        result = result.with_columns(pl.Series(
            "subjects", [clean_subjects(v) for v in catalogue["subjects"].to_list()], dtype=STRINGS
        ))
    counts = {
        "with_qid": result["wikidata"].count(),
        "with_genres": (result["genres"].list.len() > 0).sum(),
        "with_wikipedia": result["wikipedia_en"].count(),
        "with_series": result["series"].count(),
    }
    _atomic(result, dest)
    run.log(**counts)
    run.save_table("year_source", years.group_by("source").len(name="count").sort("source"))
    run.finish()
    return counts


def cli_catalogue(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak catalogue")
    parser.add_argument("--n", type=int)
    parser.add_argument("--force-stage", action="store_true")
    parser.add_argument("--skip-wikidata", action="store_true")
    parser.add_argument("--enrich-only", action="store_true")
    args = parser.parse_args(argv)
    if args.enrich_only:
        counts = enrich_catalogue()
        print(f"Matched {counts['with_qid']} works to Wikidata.")
        return 0
    cfg = CatalogueConfig.load()
    stats = build_catalogue(replace(
        cfg, n_target=cfg.n_target if args.n is None else args.n,
        force_stage=args.force_stage, skip_wikidata=args.skip_wikidata,
    ))
    print(f"Wrote {stats.n} works.")
    return 0
