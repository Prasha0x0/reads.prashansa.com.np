from __future__ import annotations

import os
import re
import tempfile
import time
import tomllib
from contextlib import nullcontext
from pathlib import Path

import httpx
import polars as pl

from pustak.paths import CONFIG, PROC

LABEL_SCHEMA = {"qid": pl.String, "lang": pl.String, "label": pl.String}
ENDPOINT = "https://query.wikidata.org/sparql"


def _agent() -> str:
    try:
        from pustak.fetch import user_agent
    except ImportError:
        with (CONFIG / "sources.toml").open("rb") as stream:
            client = tomllib.load(stream)["client"]
        contact = os.environ.get("PUSTAK_CONTACT") or client["contact"]
        return f"pustak-build/0.1 (+{contact})"
    return user_agent()


def _request(client: httpx.Client, query: str) -> list[dict]:
    headers = {"Accept": "application/sparql-results+json", "User-Agent": _agent()}
    for attempt in range(4):
        delay = 2**attempt
        try:
            response = client.post(ENDPOINT, data={"query": query}, headers=headers)
            response.raise_for_status()
            return response.json()["results"]["bindings"]
        except httpx.HTTPStatusError as error:
            status = error.response.status_code
            if attempt == 3 or (status != 429 and status < 500):
                raise
            retry = error.response.headers.get("Retry-After", "")
            if retry.isdecimal():
                delay = max(delay, int(retry))
        except httpx.TransportError:
            if attempt == 3:
                raise
        time.sleep(delay)
    raise AssertionError("unreachable")


def _save(frame: pl.DataFrame, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        tmp = Path(stream.name)
    try:
        frame.write_parquet(tmp)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def genre_labels(
    qids: list[str],
    langs: tuple[str, ...] = ("en", "hi", "ne"),
    *,
    batch: int = 200,
    session: httpx.Client | None = None,
) -> pl.DataFrame:
    ids = sorted(set(qids))
    langs = tuple(dict.fromkeys(langs))
    if batch < 1 or any(not re.fullmatch(r"Q[1-9][0-9]*", q) for q in ids):
        raise ValueError("Expected a positive batch size and Wikidata item ids")
    if any(not re.fullmatch(r"[a-zA-Z]+(?:-[a-zA-Z0-9]+)*", lang) for lang in langs):
        raise ValueError("Invalid label language")
    path = PROC / "wikidata" / "labels.parquet"
    cache = pl.read_parquet(path) if path.exists() else pl.DataFrame(schema=LABEL_SCHEMA)
    wanted = cache.filter(pl.col("qid").is_in(ids) & pl.col("lang").is_in(langs))
    known = set(wanted.select("qid", "lang").iter_rows())
    missing = [q for q in ids if any((q, lang) not in known for lang in langs)]
    if missing:
        manager = nullcontext(session) if session is not None else httpx.Client(timeout=90)
        with manager as client:
            for start in range(0, len(missing), batch):
                if start:
                    time.sleep(1)
                group = missing[start : start + batch]
                items = " ".join(f"wd:{q}" for q in group)
                languages = ", ".join(f'"{lang}"' for lang in langs)
                query = (
                    f"SELECT ?item ?label WHERE {{ VALUES ?item {{ {items} }} "
                    f"?item rdfs:label ?label . FILTER(LANG(?label) IN ({languages})) }}"
                )
                values = {}
                for binding in _request(client, query):
                    qid = binding["item"]["value"].rsplit("/", 1)[-1]
                    label = binding["label"]
                    values[qid, label["xml:lang"]] = label["value"]
                # Null records cache successful lookups for languages without a label.
                rows = [(q, lang, values.get((q, lang))) for q in group for lang in langs]
                added = pl.DataFrame(rows, schema=LABEL_SCHEMA, orient="row")
                cache = pl.concat([cache, added]).unique(["qid", "lang"], keep="last")
                _save(cache.sort("qid", "lang"), path)
    return cache.filter(
        pl.col("qid").is_in(ids) & pl.col("lang").is_in(langs) & pl.col("label").is_not_null()
    ).sort("qid", "lang")


def enrich(works: pl.DataFrame, wd: pl.DataFrame, labels: pl.DataFrame) -> pl.DataFrame:
    english = dict(labels.filter(pl.col("lang") == "en").select("qid", "label").iter_rows())
    keys = works.select("work")
    matches = (
        wd.explode("ol_ids")
        .rename({"ol_ids": "work"})
        .join(keys, on="work", how="semi")
        .sort("work", "qid")
    )
    metadata: dict[str, dict] = {}
    for row in matches.iter_rows(named=True):
        entry = metadata.setdefault(
            row["work"],
            dict(
                work=row["work"], wikidata=row["qid"], wikipedia_en=None, series=None,
                genre_qids=[], gr_work_ids=[], wd_isbn13=[], first_series=None,
            ),
        )
        entry["wikipedia_en"] = entry["wikipedia_en"] or row["enwiki"]
        for src, dst in (
            ("genres", "genre_qids"), ("gr_work_ids", "gr_work_ids"), ("isbn13", "wd_isbn13")
        ):
            entry[dst] = list(dict.fromkeys(entry[dst] + (row.get(src) or [])))
        if entry["first_series"] is None and row["series"]:
            entry["first_series"] = row["series"][0]
    for entry in metadata.values():
        entry["genres"] = list(dict.fromkeys(
            english[q] for q in entry["genre_qids"] if english.get(q)
        ))
        entry["series"] = english.get(entry.pop("first_series"))
    strings = pl.List(pl.String)
    schema = {
        "work": pl.String, "wikidata": pl.String, "wikipedia_en": pl.String, "series": pl.String,
        "genre_qids": strings, "genres": strings, "gr_work_ids": strings, "wd_isbn13": strings,
    }
    extra = pl.DataFrame(list(metadata.values()), schema=schema)
    joined = works.join(extra, on="work", how="left", maintain_order="left")
    return joined.with_columns(
        pl.col(name).fill_null(pl.lit([], dtype=strings))
        for name, dtype in schema.items() if dtype == strings
    )
