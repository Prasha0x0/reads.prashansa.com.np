"""Build query judgements in catalogue id space.

The plan calls for judged work keys. The handwritten draft stores judged rules
because the catalogue does not exist when the draft is written. resolve_rules
resolves those rules to catalogue ids. Query runs save the resolved table.
"""

from __future__ import annotations

import re
import unicodedata
from collections import defaultdict, deque
from pathlib import Path

import numpy as np
import polars as pl

from pustak import paths
from pustak.splits import Split
from pustak.text import norm_title

QUERY_SCHEMA = {"query": pl.String, "lang": pl.String, "relevant": pl.List(pl.Int32)}
_FIELDS = {"subject": "subjects", "subject_place": "subject_places", "genre": "genre_qids"}
_LANGS = ("en", "hi", "ne")


def _clean(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).split())


def _terms(rule: str) -> list[tuple[str, str, str]]:
    terms = []
    for term in rule.split("&"):
        match = re.fullmatch(r"\s*(subject_place|subject|genre)\s*([~=])\s*([^&~=]+)", term)
        if match is None:
            raise ValueError(f"Invalid query rule {rule!r}")
        field, op, value = match.groups()
        value = _clean(value)
        if not value or (field == "genre" and (op != "=" or not re.fullmatch(r"Q[1-9]\d*", value))):
            raise ValueError(f"Invalid query rule {rule!r}")
        terms.append((_FIELDS[field], op, value.casefold()))
    return terms


def load_handwritten(path: Path | None = None) -> pl.DataFrame:
    """Load the UTF-8 draft and check its ids, language counts and rule syntax."""
    if path is None:
        path = paths.ROOT / "data" / "queries" / "handwritten.csv"
    frame = pl.read_csv(path, infer_schema=False)
    if frame.columns != ["id", "query", "lang", "relevant_rule"]:
        raise ValueError("Expected id, query, lang and relevant_rule in the handwritten CSV")
    for row in frame.iter_rows():
        if any(value is None or not value.strip() for value in row):
            raise ValueError("Empty handwritten query field")
        _terms(row[3])
        if row[2] in ("ne", "hi") and not re.search(r"[\u0900-\u097f]", row[1]):
            raise ValueError(f"Expected Devanagari in {row[0]}")
    if dict(frame.group_by("lang").len().iter_rows()) != {"en": 60, "hi": 20, "ne": 20}:
        raise ValueError("Expected 60 English, 20 Hindi and 20 Nepali queries")
    if frame["id"].n_unique() != frame.height or frame.unique(["lang", "query"]).height != 100:
        raise ValueError("Duplicate handwritten query or id")
    return frame


def with_places(cat: pl.DataFrame, works: Path | None = None) -> pl.DataFrame:
    """Add Open Library subject places by work key when the catalogue does not carry them."""
    if "subject_places" in cat.columns or "work" not in cat.columns:
        return cat
    works = paths.PROC / "ol" / "works.parquet" if works is None else works
    if not works.exists():
        return cat
    places = (
        pl.scan_parquet(works).select("work", "subject_places")
        .filter(pl.col("work").is_in(cat["work"].implode()))
        .unique("work", keep="last").collect()
    )
    return cat.join(places, on="work", how="left")


def resolve_rules(cat: pl.DataFrame, handwritten: pl.DataFrame | None = None) -> pl.DataFrame:
    """Match each conjunction against individual catalogue list entries."""
    frame = load_handwritten() if handwritten is None else handwritten
    cat = with_places(cat)
    parsed = [_terms(rule) for rule in frame["relevant_rule"]]
    terms = {term for conjunction in parsed for term in conjunction}
    matches = {}
    for column in sorted({term[0] for term in terms}):
        index = defaultdict(set)
        for item, values in cat.select("id", column).iter_rows():
            for value in values or ():
                if value:
                    index[_clean(value).casefold()].add(item)
        for term in sorted(terms):
            field, op, value = term
            if field != column:
                continue
            if op == "=":
                matches[term] = index.get(value, set())
            else:
                found = set()
                for label, items in index.items():
                    if value in label:
                        found.update(items)
                matches[term] = found
    relevant = [sorted(set.intersection(*(matches[t] for t in rule))) for rule in parsed]
    return frame.select("id", "query", "lang").with_columns(
        pl.Series("relevant", relevant, dtype=pl.List(pl.Int32))
    )


def make_subject_queries(
    cat: pl.DataFrame,
    split: Split,
    n: int = 2000,
    langs: tuple[str, ...] = _LANGS,
    seed: int = 0,
    labels: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Sample distinct queries across languages after filtering their judgements."""
    langs = tuple(dict.fromkeys(langs))
    if n < 0 or set(langs).difference(_LANGS):
        raise ValueError("Expected n >= 0 and languages from en, hi and ne")
    candidates = with_places(cat.filter(pl.col("id").is_in(pl.Series(split.candidates).implode())))
    translated = defaultdict(set)
    if set(langs).difference({"en"}) and "genre_qids" in candidates.columns:
        if labels is None:
            qids = candidates["genre_qids"].explode().drop_nulls().unique().sort().to_list()
            if qids:
                from pustak.wikidata import genre_labels

                labels = genre_labels(qids)
        if labels is not None:
            for qid, lang, label in labels.select("qid", "lang", "label").iter_rows():
                if lang in langs and lang != "en" and label and _clean(label):
                    translated[qid].add((lang, _clean(label)))

    postings = defaultdict(set)
    spellings = {}
    titles = {}
    columns = ["id", "title", "subjects", "subject_places", "genre_qids"]
    for row in candidates.select(c for c in columns if c in candidates.columns).iter_rows(named=True):
        item = row["id"]
        titles[item] = norm_title(row["title"])
        queries = set()
        if "en" in langs:
            places = [_clean(p) for p in row.get("subject_places") or () if p and p.strip()]
            for subject in row.get("subjects") or ():
                if subject and subject.strip():
                    subject = _clean(subject)
                    queries.add(("en", subject))
                    queries.update(("en", f"{subject} set in {place}") for place in places)
        for qid in row.get("genre_qids") or ():
            queries.update(translated.get(qid, ()))
        for lang, text in queries:
            key = (lang, text.casefold())
            postings[key].add(item)
            spellings[key] = min(text, spellings.get(key, text))

    pools = {lang: [] for lang in langs}
    for key, items in sorted(postings.items()):
        if len(items) < 5:
            continue
        text = spellings[key]
        needle = norm_title(text)
        if needle:
            kept = sorted(i for i in items if needle not in titles[i])
            if 5 <= len(kept) <= 2000:
                pools[key[0]].append((text, key[0], kept))

    rng = np.random.default_rng(seed)
    queues = []
    for pool in pools.values():
        queues.append(deque(pool[i] for i in rng.permutation(len(pool))))
    rows = []
    while len(rows) < n and any(queues):
        for queue in queues:
            if queue and len(rows) < n:
                rows.append(queue.popleft())
    return pl.DataFrame(rows, schema=QUERY_SCHEMA, orient="row")
