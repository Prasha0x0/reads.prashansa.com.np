"""Build the static catalogue and publish complete model manifests."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import tomllib
import warnings
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from urllib.parse import quote

import numpy as np
import polars as pl

from pustak import artifacts as wire
from pustak import paths
from pustak.cf import latest_tune_run, load_S
from pustak.encoder import quantize_int8
from pustak.fusion import log_popularity
from pustak.mood import QUANTIZATION, load_pca, mood_parts, vector_digest
from pustak.query import SHIPPED_VARIANT, VARIANTS, export_query_files, query_dir
from pustak.runs import iter_runs, start_run
from pustak.text import norm_author, norm_title
from pustak.vectors import MOOD, vector_path

type Manifest = dict
TRACKS = ("open", "goodreads")
RELEASES = "https://github.com/Prasha0x0/reads.prashansa.com.np/releases/download"
HASHED = re.compile(r"[\w-]+\.[0-9a-f]{10}(?:\.[0-9]+)*\.(?:bin|json)|map\.[0-9a-f]{10}\.png")
LATIN_LETTER = r"[\p{Latin}&&\p{L}]"

# Polars uses Unicode character classes. Keep the name pattern case-sensitive
# so a phrase such as "(notes on a novel)" survives.
_NAME_WORD = r"\p{Lu}[\p{L}\p{M}.'’\-]*"
_AUTHOR = rf"{_NAME_WORD}(?:\s+(?:(?:de|van|von|du|da)\s+)?{_NAME_WORD})*"
_FORM = (
    r"(?i:novel|book|novella|memoir|play|poem|short story|story collection|collection|"
    r"series|comics?|manga|novel series|book series|short story collection|poetry collection|"
    r"graphic novel|comic book|light novel|picture book|anthology|audiobook|film)"
)
_FORM_SUFFIX = (
    rf"\s*\((?:[0-9]{{4}}\s+)?(?:{_AUTHOR}\s+)?{_FORM}"
    rf"(?: by {_AUTHOR})?(?:,?\s+[0-9]{{4}})?\)$"
)


def json_bytes(value: object) -> bytes:
    return json.dumps(
        value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False
    ).encode("utf-8")


def _record(path: str, data: bytes) -> dict:
    return {"path": path, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


class Writer:
    def __init__(self, root: Path, folder: str):
        self.root = root
        self.folder = folder
        self.groups: dict[str, list[dict]] = defaultdict(list)

    def put(
        self, group: str, data: bytes, suffix: str, part: str = "", **fields: object
    ) -> dict:
        if len(data) > wire.LIMIT:
            raise ValueError(f"{group}{part} exceeds 20 MiB")
        entry = _record("", data)
        stem = "map" if group == "map_png" else group
        name = f"{stem}.{entry['sha256'][:10]}{part}.{suffix}"
        entry.update(path=f"{self.folder}/{name}", **fields)
        target = self.root / entry["path"]
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists() and target.read_bytes() != data:
            raise ValueError(f"Conflicting content for {entry['path']}")
        target.write_bytes(data)
        self.groups[group].append(entry)
        return entry

    def table(self, group: str, value: object, part: str = "", **fields: object) -> dict:
        return self.put(group, json_bytes(value), "json", part, **fields)


def _finished(cat: pl.DataFrame) -> list[int]:
    if "pop_already_read" in cat.columns:
        return cat["pop_already_read"].fill_null(0).to_list()
    from pustak.fetch import raw_path

    path = raw_path("ol-reading-log")
    ids = {key.split("/")[-1]: i for i, key in enumerate(cat["work"])}
    counts = [0] * cat.height
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8") as stream:
        for line in stream:
            fields = line.rstrip("\r\n").split("\t")
            if len(fields) >= 3 and fields[2].strip().casefold() == "already read":
                i = ids.get(fields[0].rsplit("/", 1)[-1])
                if i is not None:
                    counts[i] += 1
    return counts


type ShelfItem = tuple[float, int, frozenset[str], str]
DEVANAGARI = re.compile(r"[\u0900-\u097f]")
REGIONAL_SUBJECTS = re.compile(
    r"\b(?:nepal\w*|kathmandu|(?:hindi|indic|nepali) literature)\b"
    r"|(?<!american )\bindian (?:literature|fiction)\b"
)
INDIA = re.compile(r"\bindia\b")
SHELF_RULES = (
    ("Popular books published before 1950",
     "Books that Open Library readers most often marked as read come first."),
    ("Nepali and South Asian books",
     "Books with a Devanagari title or author, or with Nepal, Kathmandu, Nepali, Hindi, Indian "
     "or Indic literature, or India together with fiction, among their subjects."),
    ("Popular books published since 2016",
     "Books with the most entries in Open Library reading logs come first."),
)


def _regional_fact(title: str, first_author: str, subjects: list[str]) -> str | None:
    if DEVANAGARI.search(title):
        return "Title in Devanagari"
    if DEVANAGARI.search(first_author):
        return f"Author in Devanagari: {first_author}"
    india = fiction = ""
    for subject in subjects:
        if not subject:
            continue
        folded = subject.casefold()
        if REGIONAL_SUBJECTS.search(folded):
            return f"Subject: {subject}"
        if not india and INDIA.search(folded):
            india = subject
        if not fiction and "fiction" in folded:
            fiction = subject
    if india and fiction:
        if india == fiction:
            return f"Subject: {india}"
        return f"Subjects: {india} · {fiction}"
    return None


def _shelf(title: str, rule: str, items: list[ShelfItem]) -> dict:
    ranked = sorted(items, key=lambda item: (-item[0], item[1]))
    seen: set[str] = set()
    opening = []
    for item in ranked:
        authors = item[2]
        if seen.isdisjoint(authors):
            opening.append(item)
            seen.update(authors)
            if len(opening) == 6:
                break
    selected = {item[1] for item in opening}
    display = opening.copy()
    for item in ranked:
        if len(display) == 24:
            break
        if item[1] not in selected:
            display.append(item)
    return {
        "title": title, "rule": rule,
        "ids": [item[1] for item in display],
        "facts": [item[3] for item in display],
        "ranked_ids": [item[1] for item in ranked],
    }


def _title_candidate(value: pl.Expr) -> pl.Expr:
    title = value.str.strip_chars()
    usable = title.str.contains(LATIN_LETTER) | (
        ~title.str.contains(r"\p{L}") & title.str.contains(r"[0-9]")
    )
    return pl.when(usable).then(title)


def _goodbooks_titles() -> dict[int, str]:
    from pustak.fetch import raw_path

    path = raw_path("goodbooks-10k", "books.csv")
    if not path.is_file():
        return {}
    books = pl.read_csv(path, infer_schema=False)
    key = "goodreads_book_id" if "goodreads_book_id" in books.columns else "book_id"
    titles = [
        _title_candidate(pl.col(name)) for name in ("title", "original_title")
        if name in books.columns
    ]
    matches = books.select(
        pl.col(key).str.strip_chars().cast(pl.Int64, strict=False).alias("id"),
        pl.coalesce(titles).alias("title"),
    ).drop_nulls().unique(subset="id", keep="first")
    return dict(matches.iter_rows())


def _display_titles(cat: pl.DataFrame) -> dict[int, str]:
    protected = rf"{LATIN_LETTER}|\p{{Devanagari}}|[\u0900-\u097f]"
    candidates = cat.filter(~pl.col("title").str.contains(protected))
    if candidates.is_empty():
        return {}
    books = _goodbooks_titles() if any(candidates["goodreads_ids"].to_list()) else {}
    rows = candidates.select(
        "id", "goodreads_ids", _title_candidate(pl.col("wikipedia_en")).alias("wiki")
    )
    result = {}
    for i, ids, wikipedia in rows.iter_rows():
        title = next((books[key] for key in ids or [] if key in books), wikipedia)
        if title:
            result[i] = title
    return result


def _display_overrides(path: Path, cat: pl.DataFrame) -> dict[str, dict]:
    try:
        with path.open("rb") as stream:
            overrides = tomllib.load(stream)
    except tomllib.TOMLDecodeError as exc:
        raise ValueError(f"{path}: {exc}") from exc

    works = set(cat["work"])
    allowed = {"title_en", "author_en", "authors_en", "cover_id", "why"}
    for work, entry in overrides.items():
        if work not in works:
            raise ValueError(f"{path}: unknown catalogue work {work!r}")
        where = f"{path} [{work}]"
        if not isinstance(entry, dict):
            raise ValueError(f"{where}: expected a table")
        unknown = entry.keys() - allowed
        if unknown:
            raise ValueError(f"{where}: unknown fields: {', '.join(sorted(unknown))}")
        if not isinstance(entry.get("why"), str) or not entry["why"].strip():
            raise ValueError(f"{where}: expected a nonempty why note")
        if entry.keys() == {"why"}:
            raise ValueError(f"{where}: expected title_en, author_en, authors_en or cover_id")
        for field in ("title_en", "author_en"):
            if field in entry:
                if not isinstance(entry[field], str) or not entry[field].strip():
                    raise ValueError(f"{where}: {field} must be a nonempty string")
                entry[field] = entry[field].strip()
        if "authors_en" in entry:
            names = entry["authors_en"]
            if (
                not isinstance(names, list) or not 1 <= len(names) <= 2
                or any(not isinstance(name, str) or not name.strip() for name in names)
            ):
                raise ValueError(f"{where}: authors_en must list one or two nonempty names")
            if "author_en" in entry:
                raise ValueError(f"{where}: choose one of author_en and authors_en")
            entry["authors_en"] = [name.strip() for name in names]
        if "cover_id" in entry and (type(entry["cover_id"]) is not int or entry["cover_id"] < 0):
            raise ValueError(f"{where}: cover_id must be a nonnegative integer")
    return overrides


def _byline(authors: list[str], roles: list[str] | None, leads: set[str], override: dict) -> str:
    if "authors_en" in override:
        return " and ".join(override["authors_en"])
    if "author_en" in override:
        return override["author_en"]
    if not authors:
        return ""
    primary = authors[0]
    if len(authors) < 2:
        return primary
    second = norm_author(authors[1])
    if not second or second == norm_author(primary):
        return primary
    role = roles[1] if roles and len(roles) == len(authors) == 2 else None
    author_role = isinstance(role, str) and role.strip().casefold() in {
        "author", "coauthor", "co-author", "writer", "aut",
    }
    if second in leads or author_role:
        return " and ".join(authors[:2])
    return primary


def _shared(writer: Writer, cat: pl.DataFrame, overrides_path: Path | None = None) -> None:
    overrides = _display_overrides(overrides_path, cat) if overrides_path is not None else {}
    popularity = log_popularity(cat, "open")
    finished = _finished(cat)
    cat = cat.with_columns(
        pl.col("wikipedia_en").cast(pl.String).str.strip_chars().str.replace(_FORM_SUFFIX, "")
    )
    display_titles = _display_titles(cat)
    leads = {
        norm_author(first) for (names,) in cat.select("authors").iter_rows()
        if (first := next((name for name in names or [] if name), None))
    }
    rows, search, descriptions = [], [], {}
    maps = {"isbn": defaultdict(dict), "gr": defaultdict(dict)}
    ambiguous: dict[str, set[tuple[int, int]]] = {"isbn": set(), "gr": set()}
    titles: dict[str, int | None] = {}
    shelves: list[list[ShelfItem]] = [[], [], []]
    for r in cat.iter_rows(named=True):
        i, title = r["id"], r["title"]
        display = display_titles.get(i, title)
        authors = [a for a in r["authors"] or [] if a]
        primary = authors[0] if authors else ""
        override = overrides.get(r["work"], {})
        byline = _byline(authors, r.get("author_roles"), leads, override)
        english = override.get("title_en", r["wikipedia_en"])
        cover = override.get("cover_id", r["cover_id"])
        year = r["year"]
        rows.append([
            i, r["work"], display, byline, year, cover or None, next(iter(r["langs"] or []), None),
            (r["subjects"] or [])[:5], english if english and english != display else None,
        ])
        names = dict.fromkeys(name for name in (display, title, english) if name)
        search.append([i, " ".join(names), byline])
        if r["description"]:
            descriptions[str(i)] = r["description"]
        for author in dict.fromkeys((primary, byline)):
            a = norm_author(author)
            for name in names:
                t = norm_title(name)
                if t and a:
                    key = f"{t}|{a}"
                    if titles.setdefault(key, i) != i:
                        titles[key] = None
        for group, values in (("isbn", r["isbn13"]), ("gr", r["goodreads_ids"])):
            for value in values or []:
                key = int(value)
                if group == "isbn":
                    if not re.fullmatch(r"97[89]\d{10}", str(key), flags=re.ASCII):
                        raise ValueError(f"Invalid ISBN-13 in catalogue row {i}")
                    bucket = int(str(key)[3:5])
                else:
                    bucket = key % 64
                mapping = maps[group][bucket]
                if mapping.setdefault(key, i) != i:
                    ambiguous[group].add((bucket, key))
        credits = frozenset(norm_author(name) or name.strip().casefold() for name in authors)
        credits = credits or frozenset({""})
        if year is not None and year < 1950:
            label = f"c. {-year} BC" if year < 0 else f"c. {year}" if year < 1000 else str(year)
            fact = f"{finished[i]:,} already read entries · {label}"
            shelves[0].append((finished[i], i, credits, fact))
        regional = _regional_fact(title, primary, r["subjects"] or [])
        if regional:
            shelves[1].append((float(popularity[i]), i, credits, regional))
        if year is not None and year >= 2016:
            count = r["pop_readlog"] or 0
            shelves[2].append((count, i, credits, f"{count:,} reading-log entries · {year}"))
        if len(rows) == 5000 or i + 1 == cat.height:
            start = i + 1 - len(rows)
            part = f".{start // 5000}"
            writer.table("catalogue", rows, part, start=start, rows=len(rows))
            writer.table("search-full", search[start:i + 1], part, start=start, rows=len(rows))
            rows.clear()
        if (i + 1) % 2000 == 0 or i + 1 == cat.height:
            start = i // 2000 * 2000
            writer.table("desc", descriptions, f".{i // 2000}", start=start, rows=i + 1 - start)
            descriptions.clear()
    order = np.argsort(-popularity, kind="stable")[:5000]
    writer.table("search-top5k", [search[i] for i in order])
    writer.table("titlekey", {k: v for k, v in titles.items() if v is not None})
    for group, pairs in ambiguous.items():
        for bucket, key in pairs:
            maps[group][bucket].pop(key, None)
        if pairs:
            print(f"{group}: dropped {len(pairs)} keys shared by several works")
    for group, buckets in maps.items():
        for bucket, mapping in sorted(buckets.items()):
            keys = np.asarray(sorted(mapping), dtype="<u8")
            ids = np.asarray([mapping[int(key)] for key in keys], dtype="<u4")
            spans = list(wire.ranges(len(keys), 12))
            for j, (a, b) in enumerate(spans):
                part = f".{bucket:02}" + (f".{j}" if len(spans) > 1 else "")
                writer.put(
                    group, wire.idmap_bytes(keys[a:b], ids[a:b], group), "bin", part,
                    bucket=bucket, first=str(keys[a]), last=str(keys[b - 1]),
                )
    writer.table("shelves", [
        _shelf(title, rule, items)
        for (title, rule), items in zip(SHELF_RULES, shelves, strict=True)
    ])


def _query(
    writer: Writer, track: str, variant: str | None, scratch: Path, vectors: str
) -> list[dict]:
    parent = paths.ART / "query"
    choices = sorted(p for p in parent.glob(f"{track}-*") if p.is_dir())
    if variant:
        if variant not in VARIANTS:
            raise ValueError(f"Unknown query variant {variant}")
        model = parent / f"{track}-{variant}"
    elif len(choices) == 1:
        model = choices[0]
    elif choices:
        raise ValueError(f"Select a shipped query variant for {track}")
    else:
        raise FileNotFoundError(f"No query encoder for {track}")
    site, meta = _query_site(model, scratch / f"query-{track}")
    q = Writer(writer.root, f"{track}/query")
    if "vectors" in meta and meta["vectors"] != vectors:
        raise ValueError(f"Rebuild the {track} query encoder with --vectors {vectors}")
    _query_files(q, site, meta)
    return [entry for entries in q.groups.values() for entry in entries]


def _query_site(model: Path, scratch: Path) -> tuple[Path, dict]:
    """Find the exported query files of an encoder, or export them to scratch."""
    site = model / "site"
    if (site / "query.json").is_file():
        return site, json.loads((site / "query.json").read_bytes())
    if not (model / "model.safetensors").is_file():
        raise FileNotFoundError(model / "model.safetensors")
    return scratch, export_query_files(model, scratch)


def _t1_files(q: Writer, site: Path, meta: dict) -> None:
    """Check the packed tables and retain every byte hashed by the encoder build."""
    from pustak.t1 import KINDS, _embedding_parts

    for key in ("dim", "heads", "layers", "intermediate", "vocab"):
        if type(meta.get(key)) is not int or meta[key] < 1:
            raise ValueError(f"Invalid T1 {key}")
    d, h, layers, vocab = (meta[key] for key in ("dim", "intermediate", "layers", "vocab"))
    if (
        d % (2 * meta["heads"]) or vocab > 100_000 or meta.get("max_length") != 64
        or meta.get("pooling") != "mean" or meta.get("normalize") is not True
        or type(meta.get("first_att_norm")) is bool and "first_attn_norm" not in meta
        or type(meta.get("first_attn_norm")) is not bool
    ):
        raise ValueError("Invalid T1 architecture")
    for key in ("rope_theta", "eps"):
        value = meta.get(key)
        if type(value) not in (float, int) or not np.isfinite(value) or value <= 0:
            raise ValueError(f"Invalid T1 {key}")
    for key in ("cls_id", "sep_id", "pad_id", "unk_id"):
        value = meta[key]
        if key == "unk_id" and value is None:
            continue
        if type(value) is not int or not 0 <= value < vocab:
            raise ValueError(f"Invalid T1 {key}")

    shapes = {
        "emb": (vocab, d),
        "scale": (vocab, 1),
        "dense": (layers * (4 * d + 3 * h), d),
        "dense-scale": (layers * (5 * d + 2 * h), 1),
        "norm": ((2 * layers + 1 + int(meta["first_attn_norm"])) * d, 1),
    }
    # A large embedding table is written in row ranges: emb, emb-1, emb-2 ...
    parts = list(_embedding_parts(meta))
    for role, start, end in parts:
        shapes[role] = (end - start, d)
    kinds = KINDS | {role: "emb" for role, _, _ in parts}
    files = meta["files"]
    if set(files) != {"tokenizer", *kinds}:
        raise ValueError("Incomplete or unexpected T1 file roles")
    for role in ("tokenizer", *kinds):
        suffix = "json" if role == "tokenizer" else "bin"
        name = files[role]
        if not isinstance(name, str) or not re.fullmatch(rf"{role}\.[0-9a-f]{{10}}\.{suffix}", name):
            raise ValueError(f"Invalid T1 {role} file name")
        data = (site / name).read_bytes()
        if role in kinds:
            kind = kinds[role]
            rows, cols, payload = wire.unpack(data, kind)
            itemsize = 1 if kind == "emb" else 2
            if (rows, cols) != shapes[role] or len(payload) != rows * cols * itemsize:
                raise ValueError(f"Invalid T1 {role} dimensions")
            if itemsize == 2 and not np.isfinite(np.frombuffer(payload, "<f2")).all():
                raise ValueError(f"Nonfinite T1 {role} value")
        ref = q.put(role, data, suffix)
        if PurePosixPath(ref["path"]).name != name:
            raise ValueError(f"T1 {role} content hash differs from its build")
    raw = (site / "query.json").read_bytes()
    if json.loads(raw) != meta:
        raise ValueError("T1 metadata changed during export")
    q.put("query", raw, "json")


def _query_files(q: Writer, site: Path, meta: dict) -> None:
    """Write the tokenizer, the tables and the metadata that names them."""
    if meta.get("encoder_kind") == "t1":
        _t1_files(q, site, meta)
        return
    vocab, dim = meta["vocab"], meta["dim"]
    names = {}
    for key in ("tokenizer", "emb", "scale", "weights"):
        if key == "weights" and key not in meta["files"]:
            continue
        filename = meta["files"][key]
        if Path(filename).name != filename:
            raise ValueError("Expected a query file name")
        data = (site / filename).read_bytes()
        if key == "tokenizer":
            ref = q.put(key, data, "json")
        else:
            cols = dim if key == "emb" else 1
            if len(data) != vocab * cols * (1 if key == "emb" else 2):
                raise ValueError(f"Invalid query {key} dimensions")
            ref = q.put(key, wire.pack(key, vocab, cols, data), "bin")
        names[key] = Path(ref["path"]).name
    q.table("query", meta | {"files": names})


def _mood_variant(records: list[dict], options: dict) -> tuple[str, dict | None]:
    shipped = [
        r for r in records if r["kind"] == "query" and r["model"] != "teacher"
        and r.get("role") != "historical"
        and r["config"].get("vectors") == MOOD and r["config"].get("shipped") is True
        and r["config"].get("quantization") == QUANTIZATION
    ]
    variant = options.get("variant")
    if variant:
        shipped = [r for r in shipped if r["model"] == variant]
    run = max(shipped, key=lambda r: (r["finished"], r["id"]), default=None)
    return variant or (run["model"] if run else SHIPPED_VARIANT), run


def _mood(root: Path, n: int, options: dict, scratch: Path, records: list[dict]) -> dict | None:
    """Write one mood space for all versions when its inputs exist."""
    variant, run = _mood_variant(records, options)
    if variant not in VARIANTS:
        raise ValueError(f"Unknown query variant {variant}")
    # query_dir uses the track for q3 and q4. Both tracks share the T1 build.
    track = options.get("track") or (run["config"].get("track") if run else None) or "goodreads"
    model = query_dir(track, MOOD, variant)
    source = vector_path("", MOOD)
    if not source.is_file() and not model.is_dir():
        print("No mood space. Each version keeps its own query files.")
        return None
    if not source.is_file():
        raise FileNotFoundError(source)
    site, meta = _query_site(model, scratch / "query-mood")
    if (variant == "t1") != (meta.get("encoder_kind") == "t1"):
        raise ValueError("Mood variant and query encoder kind disagree")
    if meta.get("vectors", MOOD) != MOOD:
        raise ValueError(f"Rebuild the mood query encoder with --vectors {MOOD}")
    v = np.load(source, mmap_mode="r")
    if v.ndim != 2 or len(v) != n or v.shape[1] != meta["dim"]:
        raise ValueError("Mood vectors, catalogue rows and query encoder width disagree")
    digest = vector_digest(v)
    projection = load_pca(model, vector_sha256=digest)
    dims = 0 if projection is None else len(projection[1])
    if run is not None and run["config"].get("pca_dims") != dims:
        raise ValueError(
            f"The stored mood projection has {dims} dimensions, but run {run['id']} used "
            f"{run['config'].get('pca_dims')}. Run pustak query --vectors mood --variant "
            f"{variant} --eval again."
        )
    if run is not None and run["config"].get("vector_sha256") != digest:
        raise ValueError("The mood evaluation used different item vectors")
    if projection is not None and projection[0].shape != (v.shape[1],):
        raise ValueError("Mood projection and query encoder width differ")
    q = Writer(root, "shared/query")
    _query_files(q, site, meta)
    encoder_files = [entry for group in q.groups.values() for entry in group]
    q.groups.clear()
    width = dims or v.shape[1]
    if projection is not None:
        mean, components = projection
        data = np.vstack((components, mean[None, :])).astype("<f4").tobytes()
        q.put("moodpca", wire.pack("pca", dims, v.shape[1], data), "bin")
    scales = np.empty(n, dtype="<f2")
    for j, (a, b, quantized, part_scales) in enumerate(mood_parts(v, projection)):
        scales[a:b] = part_scales
        q.put("moodvec", wire.vector_bytes(quantized), "bin", f".{j}", start=a, rows=b - a)
    q.put("moodscale", wire.pack("vecscale", n, 1, scales.tobytes()), "bin")
    return {
        "dim": width, "pca_dims": dims, "variant": variant, "vector_sha256": digest,
        "quantization": QUANTIZATION, "runs": [run["id"]] if run else [],
        "files": {"query": encoder_files, **q.groups},
    }


def _version(
    root: Path, track: str, cat: pl.DataFrame, options: dict, scratch: Path, records: list[dict],
    *, query: bool = True,
) -> dict:
    from pustak.layout import render_png

    ids = list(options.get("runs", []))
    hp = options.get("params")
    if hp is None:
        tune = latest_tune_run(track, "pustak-hybrid")
        hp = tune["metrics"]["best_params"]
        ids.append(tune["id"])
    defaults = {"vectors": "finetuned", "weights": "rating", "min_weight": 2, "cf": "sansa"}
    hp = defaults | hp
    if hp["weights"] not in ("rating", "binary") or hp["min_weight"] not in (2, 3, 4):
        raise ValueError(f"Invalid {track} profile weighting settings")
    vectors = hp["vectors"]
    v = np.load(vector_path(track, vectors), mmap_mode="r")
    if v.ndim != 2 or len(v) != cat.height or v.shape[1] < 64:
        raise ValueError(f"Invalid {track} vector shape")
    matches = [
        rec for rec in records if rec["track"] == track and rec["kind"] == "slider"
        and (defaults | rec["config"]).items() >= hp.items()
        and "w_gems" in rec["config"]
    ]
    if matches:
        slider = max(matches, key=lambda rec: rec["finished"])
        hp["w_gems"] = slider["config"]["w_gems"]
        ids.append(slider["id"])
    bandit_runs = [
        r for r in records if r["track"] == track and r["kind"] == "bandit"
        and r["config"].get("offset") == "fused_zscore"
        and r["config"].get("grid_part") == "val"
        and r["config"].get("hybrid_run") in ids
    ]
    if bandit_runs:
        bandit_run = max(bandit_runs, key=lambda r: (r["finished"], r["id"]))
        for key in ("prior_prec", "noise"):
            hp.setdefault(key, hp.get(key, bandit_run["config"][key]))
        ids.append(bandit_run["id"])
    dim, cf, k = hp["dim"], hp["cf"], hp["k_neigh"]
    if not 64 <= dim <= v.shape[1] or cf not in ("rp3beta", "ease", "sansa") or not 1 <= k <= 255:
        raise ValueError(f"Invalid {track} hybrid parameters")
    matrix = load_S(paths.ART / "cf" / f"{track}-{cf}-k{k}.npz")
    if matrix.shape != (len(v), len(v)) or np.diff(matrix.indptr).max(initial=0) > k:
        raise ValueError("CF shape or neighbour count disagrees with the tuned configuration")
    if int(hp.get("min_support", 1)) > 1:
        from pustak.cf import with_min_support
        from pustak.splits import load_split

        split = load_split(paths.PROC / f"split-{track}")
        matrix = with_min_support(matrix, split.train, int(hp["min_support"]))
        del split
    writer = Writer(root, track)
    scales = np.empty(len(v), dtype="<f2")
    for j, (a, b) in enumerate(wire.ranges(len(v), v.shape[1])):
        q, scales[a:b] = quantize_int8(v[a:b])
        writer.put("vec", wire.vector_bytes(q), "bin", f".{j}", start=a, rows=b - a)
    writer.put("vecscale", wire.pack("vecscale", len(v), 1, scales.tobytes()), "bin")
    prefix, scale = quantize_int8(v[:, :64])
    writer.put("vec64", wire.vector_bytes(prefix, scale), "bin")
    pop = log_popularity(cat, track)
    for j, (start, data) in enumerate(wire.csr_parts(matrix)):
        rows = wire.HEADER.unpack_from(data)[3]
        writer.put("cf", wire.pack("cf", rows, 0, data) if False else data, "bin", f".{j}",
                   start=start, rows=rows)
    maximum = float(pop.max(initial=0))
    values = np.rint(pop.astype(np.float64) * (65535 / maximum if maximum else 0)).astype("<u2")
    shared = Writer(root, "shared")
    writer.groups["pop"] = [
        shared.put("pop", wire.pack("pop", len(v), 1, values.tobytes()), "bin")
    ]
    from pustak.bandit import _projection

    pca_seed = int(bandit_run["config"].get("seed", 0)) if bandit_runs else 0
    projection, mean = _projection(np.asarray(v, dtype=np.float32), 64, pca_seed)
    if projection.shape != (64, v.shape[1]) or mean.shape != (v.shape[1],):
        raise ValueError("PCA and item vector widths differ")
    data = np.vstack((projection, mean[None, :])).astype("<f4").tobytes()
    writer.put("pca64", wire.pack("pca64", 64, v.shape[1], data), "bin")
    folder = paths.ART / "map"
    with np.load(folder / f"{track}.npz") as archive:
        coords, clusters = archive["coords"], archive["cluster"]
    if coords.shape != (len(v), 2) or clusters.shape != (v.shape[0],):
        raise ValueError("Map rows and catalogue ids differ")
    triples = np.column_stack((coords, clusters)).astype("<u2")
    writer.put("map", wire.pack("map", len(v), 3, triples.tobytes()), "bin")
    png = scratch / f"{track}-map.png"
    render_png(coords, clusters, png)
    writer.put("map_png", png.read_bytes(), "png")
    labels = json.loads((folder / "labels.json").read_bytes())
    if track not in labels:
        raise FileNotFoundError(f"Missing cluster labels for {track}")
    writer.table("clusters", labels[track])
    if query:
        shipped = [
            r for r in records if r["track"] == track and r["kind"] == "query"
            and r["config"].get("shipped") and r["model"] != "teacher"
            and r["config"].get("vectors", "finetuned") == vectors
        ]
        variant = options.get("variant")
        if shipped and not variant:
            choice = max(shipped, key=lambda r: r["finished"])
            variant = choice["model"]
            ids.append(choice["id"])
        writer.groups["query"] = _query(writer, track, variant, scratch, vectors)
    return {
        "default": False, "dim": v.shape[1], "params": hp, "pop_max": maximum,
        "runs": list(dict.fromkeys(ids)), "files": dict(writer.groups),
        "card": options.get("card", f"https://github.com/Prasha0x0/"
                            f"reads.prashansa.com.np/blob/main/models/cards/encoder-{track}.md"),
    }


def entries(manifest: Manifest, *, retained: bool = True) -> list[dict]:
    refs = list(manifest["catalogue"]["files"])
    refs.extend(manifest.get("reader", {}).get("books", {}).values())
    for version in [*manifest["versions"].values(), manifest.get("mood", {"files": {}})]:
        for group in version["files"].values():
            refs.extend(group)
    if retained:
        refs.extend(manifest.get("previous", []))
    unique = {}
    for entry in refs:
        path = entry["path"]
        parts = PurePosixPath(path).parts
        reader_book = parts[:2] == ("shared", "reader") and re.fullmatch(
            r"book\.[0-9a-f]{10}\.json", parts[-1]
        )
        if (
            len(parts) not in (2, 3) or parts[0] not in ("shared", *TRACKS)
            or (len(parts) == 3 and parts[1] != "query" and not reader_book)
            or not HASHED.fullmatch(parts[-1]) or "/".join(parts) != path or "\\" in path
        ):
            raise ValueError(f"Invalid asset path {path!r}")
        ref = {k: entry[k] for k in ("path", "bytes", "sha256")}
        if unique.setdefault(path, ref) != ref:
            raise ValueError(f"Conflicting hashes for {path}")
    return [unique[p] for p in sorted(unique)]


def _publish(stage: Path, dest: Path, manifest: Manifest, previous_root: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    current = dest / "manifest.json"
    old = entries(json.loads(current.read_bytes())) if current.exists() else []
    wanted = set()
    with TemporaryDirectory(dir=dest) as tmp:
        pending = Path(tmp) / "asset"
        for ref in entries(manifest):
            path = ref["path"]
            wanted.add(path)
            source = stage / path
            if not source.exists():
                source = previous_root / path
            data = source.read_bytes()
            if _record(path, data) != ref:
                raise ValueError(f"Hash or size mismatch for {source}")
            target = dest / path
            if target.exists() and target.read_bytes() == data:
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            pending.write_bytes(data)
            pending.replace(target)
        pending.write_bytes(json_bytes(manifest))
        pending.replace(current)
    for entry in old:
        if entry["path"] not in wanted:
            (dest / entry["path"]).unlink(missing_ok=True)


def _export_catalogue(proc: Path) -> pl.DataFrame:
    cache = proc / "covers-choice.parquet"
    if not cache.is_file() and (proc / "ol" / "editions.parquet").is_file():
        from pustak.catalogue import choose_covers

        choose_covers(proc)
    cat = pl.read_parquet(proc / "catalogue.parquet").sort("id")
    works = proc / "wikidata" / "works.parquet"
    if works.is_file():
        years = (
            pl.read_parquet(works, columns=["work", "wd_year"])
            .group_by("work").agg(pl.col("wd_year").min().alias("_work_year"))
        )
        cat = (
            cat.join(years, on="work", how="left", maintain_order="left")
            .with_columns(pl.min_horizontal("year", "_work_year").alias("year"))
            .drop("_work_year")
        )
    original = pl.when(pl.col("cover_id") > 0).then(pl.col("cover_id"))
    if not cache.is_file():
        return cat.with_columns(original.alias("cover_id"))
    choices = pl.read_parquet(cache, columns=["id", "cover_id"]).rename({"cover_id": "chosen"})
    cat = cat.join(choices, on="id", how="left", validate="1:1", maintain_order="left")
    chosen = pl.when(pl.col("chosen") > 0).then(pl.col("chosen"))
    return cat.with_columns(pl.coalesce(chosen, original).alias("cover_id")).drop("chosen")


def export_site(
    versions: tuple[str, ...] = TRACKS, runs: dict | None = None,
    out: Path = paths.ART / "site-models", into: Path | None = None,
    keep_previous: bool = False,
) -> Manifest:
    """Build the requested versions. Publish the manifest after all of its files."""
    import fcntl

    versions = tuple(dict.fromkeys(versions))
    if not versions or set(versions) - set(TRACKS):
        raise ValueError("Select open, goodreads or both")
    options = runs or {}
    records = [r for r in iter_runs() if r.get("finished") and not r.get("error")]
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    with (out.parent / f".{out.name}.lock").open("ab") as lock, TemporaryDirectory() as tmp:
        fcntl.flock(lock, fcntl.LOCK_EX)
        cat = _export_catalogue(paths.PROC)
        if not cat.height:
            raise ValueError("Empty catalogue")
        stage = Path(tmp) / "stage"
        shared = Writer(stage, "shared")
        overrides = paths.CONFIG / "display-overrides.toml"
        _shared(shared, cat, overrides if overrides.exists() else None)
        mood = _mood(stage, cat.height, options.get("mood", {}), Path(tmp), records)
        built = {}
        for track in versions:
            opt = options.get(track, {})
            if isinstance(opt, list):
                opt = {"runs": opt}
            try:
                built[track] = _version(
                    stage, track, cat, opt, Path(tmp), records, query=mood is None
                )
            except FileNotFoundError as exc:
                warnings.warn(f"Skipping {track}. Missing input: {exc}", stacklevel=2)
        if not built:
            raise FileNotFoundError("No requested model version has all its inputs")
        default = options.get("default", "open")
        if default not in built:
            default = next(iter(built))
        built[default]["default"] = True
        catalogue_files = [e for group in shared.groups.values() for e in group]
        manifest = {
            "schema": 1, "built": datetime.now(UTC).isoformat(),
            "catalogue": {"n": cat.height, "files": catalogue_files}, "versions": built,
        }
        if mood is not None:
            manifest["mood"] = mood
        if (paths.PROC / "reader/index.json").is_file():
            from pustak.reader import export_reader

            reader = export_reader(Writer(stage, "shared/reader"), paths.PROC, set(cat["work"]))
            if reader:
                manifest["reader"] = reader
        old = out / "manifest.json"
        if keep_previous and old.exists():
            active = {e["path"] for e in entries(manifest)}
            manifest["previous"] = [
                e for e in entries(json.loads(old.read_bytes()), retained=False)
                if e["path"] not in active
            ]
        _publish(stage, out, manifest, out)
        if into is not None and Path(into).resolve() != out.resolve():
            _publish(stage, Path(into), manifest, out) if False else _publish(out, Path(into), manifest, out)
    sizes = Counter()
    for ref in entries(manifest, retained=False):
        sizes[Path(ref["path"]).name.split(".")[0]] += ref["bytes"]
    config = {
        "versions": list(built),
        "vectors": {track: version["params"]["vectors"] for track, version in built.items()},
        "mood": None if mood is None else {k: v for k, v in mood.items() if k != "files"},
    }
    with start_run("export", "all", "export-site", "measure", config) as run:
        run.log(file_group_bytes=dict(sizes), bytes=sum(e["bytes"] for e in entries(manifest)))
    return manifest


def write_lock(
    manifest: Manifest, release_tag: str, out: Path = paths.ROOT / "site/models.lock.json"
) -> None:
    if not release_tag.strip():
        raise ValueError("Expected a release tag")
    refs = [_record("manifest.json", json_bytes(manifest)), *entries(manifest)]
    base = f"{RELEASES}/{quote(release_tag, safe='')}/"
    for ref in refs:
        ref["url"] = base + quote(ref["path"].replace("/", "__"), safe="")
    out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out.parent) as tmp:
        pending = Path(tmp) / "lock"
        pending.write_bytes(json_bytes({"release": release_tag, "files": refs}))
        pending.replace(out)


def cli_export_site(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak export-site")
    parser.add_argument("--versions", default="open,goodreads")
    parser.add_argument("--into", type=Path)
    parser.add_argument("--lock-only", action="store_true")
    parser.add_argument("--release")
    parser.add_argument("--keep-previous", action="store_true")
    parser.add_argument("--default", choices=TRACKS, default="goodreads")
    args = parser.parse_args(argv)
    out = paths.ART / "site-models"
    if args.lock_only != bool(args.release):
        parser.error("--lock-only and --release must be used together")
    if args.lock_only:
        data = (out / "manifest.json").read_bytes()
        manifest = json.loads(data)
        if data != json_bytes(manifest):
            raise ValueError("Unexpected manifest encoding")
        for ref in entries(manifest):
            if _record(ref["path"], (out / ref["path"]).read_bytes()) != ref:
                raise ValueError(f"Release asset mismatch: {ref['path']}")
        write_lock(manifest, args.release, paths.ROOT / "site/models.lock.json")
    else:
        versions = tuple(t.strip() for t in args.versions.split(","))
        export_site(
            versions, runs={"default": args.default}, out=out,
            into=args.into, keep_previous=args.keep_previous,
        )
    return 0
