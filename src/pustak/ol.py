from __future__ import annotations

import gzip
import logging
import os
import re
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb
import polars as pl

from pustak.fetch import raw_path
from pustak.paths import PROC, RAW

_LOG = logging.getLogger(__name__)
_PREFIX = r"^/(works|books|authors|languages|people/[^/]+/lists)/"
_TABLES = ("works", "editions", "authors", "redirects", "ratings", "readlog", "lists", "wikidata")


def short_key(s: str) -> str:
    return re.sub(_PREFIX, "", s, count=1)


def follow_redirects(
    keys: pl.Series, redirects: pl.DataFrame, max_hops: int = 5
) -> pl.Series:
    if max_hops < 0:
        raise ValueError("max_hops must be nonnegative")
    edges: dict[str, str] = {}
    for src, dst in redirects.select("src", "dst").drop_nulls().iter_rows():
        if src not in edges or dst < edges[src]:
            edges[src] = dst
    result = {}
    for src in edges:
        key = src
        path = [src]
        for _ in range(max_hops):
            target = edges.get(key)
            if target is None:
                break
            if target in path:
                key = min(path[path.index(target):])
                break
            path.append(target)
            key = target
        result[src] = key
    return keys.replace(result) if result else keys.clone()


def _literal(value: str | Path) -> str:
    return "'" + str(value).replace("'", "''") + "'"


def _canonical_keys(db: duckdb.DuckDBPyConnection, directory: Path) -> None:
    """Resolve five redirect edges. Choose the smallest key in a cycle."""
    path = _literal(directory / "redirects.parquet")
    db.execute(f"""
        CREATE TEMP TABLE redirect_edges AS SELECT src, min(dst) AS dst
        FROM read_parquet({path}) WHERE src IS NOT NULL AND dst IS NOT NULL GROUP BY src
    """)
    db.execute("""
        CREATE TEMP TABLE canonical_keys AS
        WITH RECURSIVE walk(src, dst, visited, depth, done) AS (
            SELECT src, src, [src], 0, false FROM redirect_edges
            UNION ALL
            SELECT w.src,
                   CASE WHEN list_contains(visited, e.dst)
                        THEN list_min(visited[list_position(visited, e.dst):])
                        ELSE coalesce(e.dst, w.dst) END,
                   list_append(visited, e.dst), depth + 1,
                   e.dst IS NULL OR list_contains(visited, e.dst)
            FROM walk w LEFT JOIN redirect_edges e ON w.dst=e.src
            WHERE depth < 5 AND NOT done
        )
        SELECT src, dst FROM walk WHERE depth=5 OR done
    """)
    db.execute("DROP TABLE redirect_edges")


@contextmanager
def _database(
    temp: Path, threads: int | None, memory_limit: str
) -> Iterator[duckdb.DuckDBPyConnection]:
    # A host may raise the limits to its real size (for example 22GB and 6 threads on 32 GB RAM).
    memory_limit = os.environ.get("PUSTAK_DUCKDB_MEMORY", memory_limit)
    if env_threads := os.environ.get("PUSTAK_DUCKDB_THREADS"):
        threads = int(env_threads)
    if threads is None:
        threads = min(os.process_cpu_count() or 1, 4)
    if threads < 1:
        raise ValueError("threads must be positive")
    with duckdb.connect() as db:
        db.execute(f"SET memory_limit = {_literal(memory_limit)}")
        db.execute(f"SET threads = {int(threads)}")
        db.execute("SET preserve_insertion_order = false")
        db.execute(f"SET temp_directory = {_literal(temp / 'spill')}")
        yield db


def _copy_parquet(db: duckdb.DuckDBPyConnection, query: str, path: Path) -> int:
    count, = db.execute(
        f"COPY ({query}) TO {_literal(path)} (FORMAT parquet, COMPRESSION zstd)"
    ).fetchall()[0]
    return count


def _dump_path(raw: Path, table: str) -> Path:
    source = "ol-" + ("reading-log" if table == "readlog" else table)
    path = raw / source / raw_path(source).name
    if not path.is_file():
        raise FileNotFoundError(path)
    return path


def _line_count(path: Path) -> int:
    count = 0
    last = b""
    with gzip.open(path, "rb") as stream:
        while block := stream.read(4 * 1024 * 1024):
            count += block.count(b"\n")
            last = block[-1:]
    return count + int(bool(last) and last != b"\n")


def _scan(path: Path, table: str) -> str:
    names = ["record_type", "k", "rev", "ts", "payload"]
    quote = ""
    if table == "wikidata":
        names = ["qid", "payload", "ts"]
        quote = '"'
    elif table in {"ratings", "readlog"}:
        names = ["k", "edition", "entry", "day"]
    columns = ", ".join(f"'{name}': 'VARCHAR'" for name in names)
    return f"""
        read_csv({_literal(path)}, delim='\\t', quote={_literal(quote)}, escape={_literal(quote)},
                 header=false, columns={{{columns}}}, all_varchar=true, auto_detect=false,
                 max_line_size=67108864, buffer_size=67108864, parallel=false,
                 ignore_errors=true, compression='gzip')
    """


def _projection(table: str) -> tuple[str, str]:
    if table == "works":
        return """
            sk(k) AS work, j->>'$.title' AS title, j->>'$.subtitle' AS subtitle,
            list_transform(strings_at(j, '$.authors[*].author.key'), lambda x: sk(x)) AS author_keys,
            strings_at(j, '$.subjects[*]') AS subjects,
            strings_at(j, '$.subject_places[*]') AS subject_places,
            coalesce(j->>'$.description.value',
                     CASE WHEN json_type(j, '$.description') = 'VARCHAR'
                          THEN j->>'$.description' END) AS description,
            coalesce(from_json(j->'$.covers', '["BIGINT"]'), []::BIGINT[]) AS covers,
            j->>'$.first_publish_date' AS first_publish_date
        """, "regexp_full_match(work, 'OL[0-9]+W')"
    if table == "editions":
        return """
            sk(k) AS edition,
            sk(list_filter(strings_at(j, '$.works[*].key'),
                           lambda x: regexp_full_match(x, '/works/OL[0-9]+W'))[1]) AS work,
            strings_at(j, '$.isbn_10[*]') AS isbn10,
            strings_at(j, '$.isbn_13[*]') AS isbn13,
            strings_at(j, '$.identifiers.goodreads[*]') AS goodreads,
            list_transform(strings_at(j, '$.languages[*].key'), lambda x: sk(x)) AS langs,
            coalesce(from_json(j->'$.covers', '["BIGINT"]'), []::BIGINT[]) AS covers,
            j->>'$.publish_date' AS publish_date
        """, "regexp_full_match(edition, 'OL[0-9]+M') AND regexp_full_match(work, 'OL[0-9]+W')"
    if table == "authors":
        return "sk(k) AS author, j->>'$.name' AS name", "regexp_full_match(author, 'OL[0-9]+A')"
    if table == "lists":
        return """
            regexp_extract(k, '(?:^|/)(OL[0-9]+L)$', 1) AS list_id,
            list_transform(
                list_filter(strings_at(j, '$.seeds[*].key'),
                            lambda x: regexp_full_match(x, '/(works/OL[0-9]+W|books/OL[0-9]+M)')),
                lambda x: sk(x)
            ) AS seeds
        """, "list_id <> ''"
    if table == "redirects":
        return "sk(k) AS src, sk(j->>'$.location') AS dst", """
            src IS NOT NULL AND dst IS NOT NULL
            AND NOT starts_with(src, '/people/') AND NOT starts_with(dst, '/people/')
        """
    if table in {"ratings", "readlog"}:
        entry = "entry AS shelf"
        condition = "shelf IS NOT NULL"
        if table == "ratings":
            entry = """
                CASE WHEN regexp_full_match(entry, '[1-5]')
                     THEN try_cast(entry AS TINYINT) END AS rating
            """
            condition = "rating BETWEEN 1 AND 5"
        return (
            f"sk(k) AS work, {entry}, try_cast(day AS DATE) AS date",
            f"regexp_full_match(work, 'OL[0-9]+W') AND {condition}",
        )
    properties = {
        "ol_ids": "P648", "gr_work_ids": "P8383", "isbn13": "P212", "genres": "P136",
        "series": "P179", "awards": "P166", "orig_lang": "P364", "work_lang": "P407",
    }
    fields = ["qid"]
    for name, prop in properties.items():
        values = f"strings_at(j, '$.statements.{prop}[*].value.content')"
        if name == "isbn13":
            values = f"list_transform({values}, lambda x: regexp_replace(x, '[^0-9]', '', 'g'))"
        fields.append(f"{values} AS {name}")
    fields.extend(["j->>'$.sitelinks.enwiki.title' AS enwiki", "j->>'$.labels.en' AS label_en"])
    return ", ".join(fields), "regexp_full_match(qid, 'Q[0-9]+')"


def stage_dumps(
    raw: Path = RAW,
    out: Path = PROC / "ol",
    *,
    threads: int | None = None,
    memory_limit: str = "12GB",
    only: list[str] | None = None,
    force: bool = False,
) -> dict[str, int]:
    tables = _TABLES if only is None else tuple(dict.fromkeys(only))
    if unknown := set(tables).difference(_TABLES):
        raise ValueError(f"Unknown staging tables: {sorted(unknown)}")
    tmp = out / ".tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    counts = {}
    with TemporaryDirectory(dir=tmp) as directory:
        temp = Path(directory)
        with _database(temp, threads, memory_limit) as db:
            db.execute(f"CREATE MACRO sk(x) AS regexp_replace(x, '{_PREFIX}', '')")
            db.execute("""
                CREATE MACRO strings_at(doc, jp) AS
                    coalesce(json_extract_string(doc, jp), []::VARCHAR[])
            """)
            for table in tables:
                target = out / f"{table}.parquet"
                if target.exists() and not force:
                    counts[table] = db.execute(
                        "SELECT count(*) FROM read_parquet(?)", [str(target)]
                    ).fetchall()[0][0]
                    continue
                path = _dump_path(raw, table)
                source = _scan(path, table)
                if table not in {"ratings", "readlog"}:
                    source = f"""
                        (SELECT * EXCLUDE (payload), try_cast(payload AS JSON) AS j
                         FROM {source}) AS decoded
                    """
                fields, condition = _projection(table)
                valid = "" if table in {"ratings", "readlog"} else "WHERE json_type(j) = 'OBJECT'"
                query = f"""
                    SELECT * FROM (SELECT {fields} FROM {source} {valid}) AS records
                    WHERE {condition}
                """
                staged = temp / target.name
                counts[table] = _copy_parquet(db, query, staged)
                skipped = _line_count(path) - counts[table]
                if skipped:
                    _LOG.warning("%s: skipped %d malformed or ineligible rows", table, skipped)
                staged.replace(target)
    return counts
