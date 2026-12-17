from __future__ import annotations

import json
import os
import re
import tempfile
import time
import tomllib
from collections import defaultdict
from collections.abc import Callable, Iterator
from contextlib import nullcontext
from email.utils import parsedate_to_datetime
from pathlib import Path

import httpx
import polars as pl

from pustak.paths import CONFIG, PROC

LABEL_SCHEMA = {"qid": pl.String, "lang": pl.String, "label": pl.String}
WORK_SCHEMA = {
    "work": pl.String,
    "qid": pl.String,
    "genre_qids": pl.List(pl.String),
    "series_qids": pl.List(pl.String),
    "gr_work_ids": pl.List(pl.Int64),
    "isbn13": pl.List(pl.String),
    "enwiki": pl.String,
    "wd_year": pl.Int16,
}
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


def _retry_after(response: httpx.Response) -> float:
    value = response.headers.get("Retry-After", "").strip()
    if value.isdecimal():
        return int(value)
    try:
        return max(0, parsedate_to_datetime(value).timestamp() - time.time())
    except (ValueError, TypeError, OverflowError):
        return 0


class _SmallerBatch(Exception):
    pass


def _request(client: httpx.Client, query: str, *, can_split: bool = False) -> list[dict]:
    headers = {"Accept": "application/sparql-results+json", "User-Agent": _agent()}
    for attempt in range(4):
        delay = 2**attempt
        timeout = False
        try:
            response = client.post(ENDPOINT, data={"query": query}, headers=headers)
            response.raise_for_status()
            return response.json()["results"]["bindings"]
        except httpx.HTTPStatusError as error:
            response = error.response
            status = response.status_code
            if status != 429 and not response.is_server_error:
                raise
            timeout = status == 504 or (
                response.is_server_error and "TimeoutException" in response.text
            )
            if attempt == 3 and not (can_split and timeout):
                raise
            delay = max(delay, _retry_after(response))
        except httpx.TransportError as error:
            timeout = isinstance(error, httpx.TimeoutException)
            if attempt == 3 and not (can_split and timeout):
                raise
        time.sleep(delay)
        if can_split and timeout:
            raise _SmallerBatch
    raise AssertionError("Retry loop ended without a result")


class _Batches:
    def __init__(self, client: httpx.Client, size: int):
        self.client = client
        self.size = size
        self.started = False

    def fetch(
        self, ids: list[str], query: Callable[[list[str]], str]
    ) -> Iterator[tuple[list[str], list[dict]]]:
        start = 0
        while start < len(ids):
            group = ids[start : start + self.size]
            if self.started:
                time.sleep(1)
            self.started = True
            try:
                bindings = _request(self.client, query(group), can_split=len(group) > 1)
            except _SmallerBatch:
                self.size = max(1, len(group) // 2)
                continue
            start += len(group)
            yield group, bindings


def _save(frame: pl.DataFrame, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        tmp = Path(stream.name)
    try:
        frame.write_parquet(tmp)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def _work_query(route: str, ids: list[str]) -> str:
    prop = {"ol": "P648", "gr": "P8383"}[route]
    values = " ".join(json.dumps(value) for value in ids)
    return f"""
        SELECT ?item
            (GROUP_CONCAT(DISTINCT ?{route}; separator="|") AS ?matched)
            (GROUP_CONCAT(DISTINCT STR(?genre); separator="|") AS ?genre_qids)
            (GROUP_CONCAT(DISTINCT STR(?series); separator="|") AS ?series_qids)
            (GROUP_CONCAT(DISTINCT ?workId; separator="|") AS ?gr_work_ids)
            (GROUP_CONCAT(DISTINCT ?isbn; separator="|") AS ?isbn13)
            (SAMPLE(?enwiki) AS ?title)
            (MIN(YEAR(?date)) AS ?wd_year)
        WHERE {{
            VALUES ?{route} {{ {values} }}
            ?item wdt:{prop} ?{route} .
            OPTIONAL {{ ?item wdt:P136 ?genre }}
            OPTIONAL {{ ?item wdt:P179 ?series }}
            OPTIONAL {{ ?item wdt:P8383 ?workId }}
            OPTIONAL {{ ?item wdt:P212 ?isbn }}
            OPTIONAL {{ ?item wdt:P577 ?date }}
            OPTIONAL {{
                ?article schema:about ?item ;
                         schema:isPartOf <https://en.wikipedia.org/> ;
                         schema:name ?enwiki .
            }}
        }} GROUP BY ?item
    """


def _values(binding: dict, name: str) -> list[str]:
    value = binding.get(name, {}).get("value", "")
    return list(dict.fromkeys(part for part in value.split("|") if part))


def _matches(bindings: list[dict], owners: dict[str, list[str]]) -> dict[str, dict]:
    matches = {}
    for binding in bindings:
        qid = binding["item"]["value"].rsplit("/", 1)[-1]
        ids = _values(binding, "gr_work_ids")
        try:
            year = int(binding["wd_year"]["value"])
        except (KeyError, ValueError):
            year = None
        item = {
            "qid": qid,
            "genre_qids": [v.rsplit("/", 1)[-1] for v in _values(binding, "genre_qids")],
            "series_qids": [v.rsplit("/", 1)[-1] for v in _values(binding, "series_qids")],
            "gr_work_ids": list(dict.fromkeys(
                int(v) for v in ids if re.fullmatch(r"[0-9]{1,19}", v) and 0 < int(v) < 2**63
            )),
            "isbn13": _values(binding, "isbn13"),
            "enwiki": binding.get("title", {}).get("value") or None,
            "wd_year": year if year is not None and 1 <= year <= 2030 else None,
        }
        for value in _values(binding, "matched"):
            for work in owners.get(value, []):
                if work not in matches or qid < matches[work]["qid"]:
                    matches[work] = item
    return matches


def work_items(
    ol_keys: list[str],
    gr_pairs: list[tuple[int, str]],
    *,
    batch: int = 400,
    session: httpx.Client | None = None,
    cache: Path = PROC / "wikidata" / "works.parquet",
) -> pl.DataFrame:
    """Look up catalogue works by Open Library id, then by Goodreads work id."""
    if batch < 1:
        raise ValueError("Expected a positive batch size")
    cache = Path(cache)
    stored = pl.read_parquet(cache) if cache.is_file() else pl.DataFrame(schema=WORK_SCHEMA)
    if "wd_year" not in stored.columns:
        # Every row in this parquet predates P577 lookups. Rebuild batches on demand.
        stored = pl.DataFrame(schema=WORK_SCHEMA)
    keys = list(dict.fromkeys(ol_keys))
    known = set(stored["work"])
    missing = [key for key in keys if key not in known]
    if missing:
        goodreads = defaultdict(list)
        for gr, work in gr_pairs:
            goodreads[work].append(str(gr))
        owners = defaultdict(list)
        for work in missing:
            owners[work.removeprefix("/works/")].append(work)
        manager = nullcontext(session) if session is not None else httpx.Client(timeout=90)
        with manager as client:
            batches = _Batches(client, batch)
            for group, bindings in batches.fetch(list(owners), lambda ids: _work_query("ol", ids)):
                works = [work for value in group for work in owners[value]]
                matches = _matches(bindings, owners)
                fallback = defaultdict(list)
                for work in works:
                    if work not in matches:
                        for gr in goodreads[work]:
                            fallback[gr].append(work)
                for _, result in batches.fetch(list(fallback), lambda ids: _work_query("gr", ids)):
                    for work, item in _matches(result, fallback).items():
                        if work not in matches or item["qid"] < matches[work]["qid"]:
                            matches[work] = item
                miss = dict(
                    qid=None, genre_qids=[], series_qids=[], gr_work_ids=[], isbn13=[],
                    enwiki=None, wd_year=None,
                )
                rows = [{"work": work, **matches.get(work, miss)} for work in works]
                stored = pl.concat([stored, pl.DataFrame(rows, schema=WORK_SCHEMA)])
                _save(stored, cache)
    requested = pl.DataFrame({"work": keys}, schema={"work": pl.String})
    return requested.join(stored, on="work", how="left", maintain_order="left")


def genre_labels(
    qids: list[str],
    langs: tuple[str, ...] = ("en", "hi", "ne"),
    *,
    batch: int = 200,
    session: httpx.Client | None = None,
) -> pl.DataFrame:
    """Fetch labels for genre and series items in the requested languages."""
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
        languages = ", ".join(f'"{lang}"' for lang in langs)

        def query(group: list[str]) -> str:
            items = " ".join(f"wd:{q}" for q in group)
            return (
                f"SELECT ?item ?label WHERE {{ VALUES ?item {{ {items} }} "
                f"?item rdfs:label ?label . FILTER(LANG(?label) IN ({languages})) }}"
            )

        manager = nullcontext(session) if session is not None else httpx.Client(timeout=90)
        with manager as client:
            for group, bindings in _Batches(client, batch).fetch(missing, query):
                values = {}
                for binding in bindings:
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
