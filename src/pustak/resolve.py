from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb
import polars as pl

from pustak.ol import _canonical_keys, _copy_parquet, _database
from pustak.paths import PROC
from pustak.text import norm_author, norm_title

KEYS = ("isbn13", "gr_book", "gr_work", "title_author")


def _isbn13_check(body: str) -> int:
    total = sum(int(digit) * (1 if i % 2 == 0 else 3) for i, digit in enumerate(body))
    return -total % 10


def normalize_isbn(s: str | None) -> str | None:
    if s is None:
        return None
    value = re.sub(r"""[\s'"\-]""", "", s.strip().removeprefix("=")).upper()
    if re.fullmatch(r"97[89][0-9]{10}", value):
        return value if _isbn13_check(value[:12]) == int(value[-1]) else None
    if not re.fullmatch(r"[0-9]{6,9}[0-9X]", value):
        return None
    value = value.zfill(10)
    total = sum(int(ch) * (10 - i) for i, ch in enumerate(value[:9]))
    check = 10 if value[-1] == "X" else int(value[-1])
    if (total + check) % 11:
        return None
    body = "978" + value[:9]
    return body + str(_isbn13_check(body))


def goodbooks_isbn(s: str | None) -> str | None:
    if not s:
        return None
    digits = re.sub(r"""[\s'"\-]""", "", s.strip().removeprefix("=")).upper()
    if re.fullmatch(r"[0-9]{7,9}", digits):
        digits = digits.zfill(10)
    if len(digits) not in {10, 13}:
        return None
    return normalize_isbn(digits)


def _title_key(title: str | None, author: str | None) -> str | None:
    title, author = norm_title(title), norm_author(author)
    return f"{title}|{author}" if title and author else None


@dataclass
class WorkIndex:
    isbn13: Path | pl.DataFrame
    gr_book: Path | pl.DataFrame
    gr_work: Path | pl.DataFrame
    title_author: Path | pl.DataFrame
    conflicts: dict[str, int] = field(default_factory=dict)

    def register(self, db: duckdb.DuckDBPyConnection) -> None:
        for key in KEYS:
            value = getattr(self, key)
            if isinstance(value, Path):
                db.read_parquet(str(value)).create_view(f"idx_{key}")
            else:
                db.register(f"idx_{key}", value)


@dataclass
class MatchReport:
    source: str
    rows_in: int
    rows_matched: int
    by_isbn: int
    by_goodreads_id: int
    by_wikidata: int
    by_title_author: int
    dropped: int

    def to_dict(self) -> dict[str, str | int]:
        return asdict(self)


def _functions(db: duckdb.DuckDBPyConnection) -> None:
    db.create_function("isbn", normalize_isbn, ["VARCHAR"], "VARCHAR", null_handling="special")
    db.create_function(
        "title_key", _title_key, ["VARCHAR", "VARCHAR"], "VARCHAR", null_handling="special"
    )


def build_index(
    ol: Path = PROC / "ol", out: Path = PROC / "index", *, reuse: bool = True
) -> WorkIndex:
    """Build the lookup tables in ``out/base`` (never remapped; the catalogue writes remapped
    copies into ``out``). With ``reuse``, tables that exist from an earlier build are returned
    as they are: they depend only on the staged dumps."""
    base = out / "base"
    done = base / "conflicts.json"
    if reuse and done.exists() and all((base / f"{key}.parquet").exists() for key in KEYS):
        return WorkIndex(
            **{key: base / f"{key}.parquet" for key in KEYS},
            conflicts=json.loads(done.read_text(encoding="utf-8")),
        )
    base.mkdir(parents=True, exist_ok=True)
    out = base
    candidates = {
        "isbn13": """
            SELECT isbn(raw_id) AS id, work FROM (
                SELECT unnest(list_concat(isbn10, isbn13)) AS raw_id, work FROM ed
                UNION ALL
                SELECT unnest(isbn13) AS raw_id, work FROM wd
            )
        """,
        "gr_book": "SELECT unnest(goodreads) AS id, work FROM ed",
        "gr_work": "SELECT unnest(gr_work_ids) AS id, work FROM wd",
        "title_author": """
            SELECT title_key(w.title, a.name) AS id, coalesce(r.dst, w.work) AS work
            FROM works w LEFT JOIN canonical_keys r ON w.work=r.src
            LEFT JOIN canonical_keys ar ON w.author_keys[1]=ar.src
            JOIN authors a ON a.author=coalesce(ar.dst,w.author_keys[1])
        """,
    }
    conflicts = {}
    with TemporaryDirectory(dir=out) as directory:
        temp = Path(directory)
        with _database(temp, None, "10GB") as db:
            _functions(db)
            _canonical_keys(db, ol)
            for table in ("editions", "works", "authors", "wikidata"):
                db.read_parquet(str(ol / f"{table}.parquet")).create_view(table)
            ed = temp / "ed.parquet"
            _copy_parquet(db, """
                SELECT e.* REPLACE (coalesce(r.dst,e.work) AS work)
                FROM editions e LEFT JOIN canonical_keys r ON e.work=r.src
            """, ed)
            db.read_parquet(str(ed)).create_view("ed")
            db.execute("""
                CREATE TEMP TABLE counts AS
                SELECT work, count(DISTINCT edition) AS n FROM ed GROUP BY work
            """)
            db.execute("""
                CREATE TEMP VIEW wd AS
                SELECT coalesce(r.dst,w.ol_id) AS work, w.gr_work_ids, w.isbn13
                FROM (SELECT unnest(ol_ids) AS ol_id, gr_work_ids, isbn13 FROM wikidata) w
                LEFT JOIN canonical_keys r ON w.ol_id=r.src
                WHERE regexp_full_match(w.ol_id,'OL[0-9]+W')
            """)
            for key, query in candidates.items():
                db.execute(f"""
                    CREATE TEMP TABLE winners AS
                    SELECT id, first(work ORDER BY coalesce(n,0) DESC,work) AS work,
                           count(*) AS works_per_id
                    FROM (
                        SELECT DISTINCT c.id,c.work FROM ({query}) c
                        SEMI JOIN works w ON w.work=c.work
                        WHERE c.id IS NOT NULL AND c.id<>''
                    ) pairs LEFT JOIN counts USING(work) GROUP BY id
                """)
                conflicts[key] = db.execute(
                    "SELECT count(*) FROM winners WHERE works_per_id>1"
                ).fetchall()[0][0]
                unique = "WHERE works_per_id=1" if key == "title_author" else ""
                _copy_parquet(
                    db, f"SELECT id AS {key},work FROM winners {unique} ORDER BY id",
                    temp / f"{key}.parquet",
                )
                db.execute("DROP TABLE winners")
        for key in KEYS:
            (temp / f"{key}.parquet").replace(out / f"{key}.parquet")
    done.write_text(json.dumps(conflicts, sort_keys=True), encoding="utf-8")
    return WorkIndex(**{key: out / f"{key}.parquet" for key in KEYS}, conflicts=conflicts)


def _resolve_table(
    db: duckdb.DuckDBPyConnection, inputs: str, source: str, dest: Path
) -> MatchReport:
    """Resolve numbered rows against the four registered index relations."""
    query = f"""
        WITH votes AS (
            SELECT b.rid, i.work, count(DISTINCT i.isbn13) AS n
            FROM {inputs} b, unnest(b.isbns) u(raw_id)
            JOIN idx_isbn13 i ON i.isbn13=isbn(raw_id)
            GROUP BY b.rid,i.work
        ), isbn_hits AS (
            SELECT rid,work FROM votes
            QUALIFY row_number() OVER (PARTITION BY rid ORDER BY n DESC,work)=1
        ), gr_hits AS (
            SELECT b.rid,first(i.work ORDER BY u.pos) AS work
            FROM {inputs} b, unnest(b.gr_book_ids) WITH ORDINALITY u(id,pos)
            JOIN idx_gr_book i ON i.gr_book=u.id GROUP BY b.rid
        )
        SELECT b.src_id,coalesce(s.work,g.work,w.work,t.work) AS work,
               CASE WHEN s.work IS NOT NULL THEN 'isbn' WHEN g.work IS NOT NULL THEN 'goodreads'
                    WHEN w.work IS NOT NULL THEN 'wikidata'
                    WHEN t.work IS NOT NULL THEN 'title_author' END AS how
        FROM {inputs} b LEFT JOIN isbn_hits s USING(rid) LEFT JOIN gr_hits g USING(rid)
        LEFT JOIN idx_gr_work w ON w.gr_work=b.gr_work_id
        LEFT JOIN idx_title_author t ON t.title_author=title_key(b.title,b.author)
        ORDER BY b.rid
    """
    n = _copy_parquet(db, query, dest)
    counts = dict(db.execute(
        "SELECT how,count(*) FROM read_parquet(?) GROUP BY how", [str(dest)]
    ).fetchall())
    return MatchReport(
        source, n, n - counts.get(None, 0), counts.get("isbn", 0), counts.get("goodreads", 0),
        counts.get("wikidata", 0), counts.get("title_author", 0), counts.get(None, 0),
    )


def resolve_books(
    books: pl.DataFrame, index: WorkIndex, *, source: str = "books"
) -> tuple[pl.DataFrame, MatchReport]:
    with TemporaryDirectory() as directory:
        temp = Path(directory)
        with _database(temp, None, "10GB") as db:
            _functions(db)
            index.register(db)
            db.register("books", books.with_row_index("rid").with_columns(
                pl.col("isbns", "gr_book_ids").cast(pl.List(pl.String)),
                pl.col("gr_work_id", "title", "author").cast(pl.String),
            ))
            dest = temp / "matches.parquet"
            report = _resolve_table(db, "books", source, dest)
            return pl.read_parquet(dest), report
