"""Select, fetch, build and export reader editions."""

from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory

import polars as pl

from pustak import paths
from pustak import reader_gutenberg as pg
from pustak import reader_se as se
from pustak.reader_se import *  # noqa: F403  Preserve the existing reader interfaces.
from pustak.runs import start_run

TOTAL_BYTES = 50_000_000
PG_BOOKS = 300


def _checksum(path: Path) -> str:
    return se.digest(path.read_bytes())


def _selection(proc: Path) -> tuple[dict, str]:
    path = proc / "reader-gutenberg-selection.json"
    raw = path.read_bytes()
    selected = json.loads(raw)
    if selected["se"] != _checksum(proc / "reader-editions.parquet"):
        raise ValueError("Run reader select --source gutenberg for the current SE pins")
    if selected["catalogue"] != _checksum(proc / "catalogue.parquet"):
        raise ValueError("Run reader select --source gutenberg for the current catalogue")
    return selected, se.digest(raw)


def _pg_pins(proc: Path) -> tuple[dict, str]:
    _, selection_hash = _selection(proc)
    raw = (proc / "reader-gutenberg-pins.json").read_bytes()
    pins = json.loads(raw)
    if pins["selection"] != selection_hash:
        raise ValueError("Run reader fetch --source gutenberg for the current selection")
    return pins, se.digest(raw)


def _select(proc: Path, raw: Path, client: pg.Client) -> dict:
    catalogue = (proc / "catalogue.parquet").read_bytes()
    se_data = (proc / "reader-editions.parquet").read_bytes()
    table = pl.read_parquet(se_data)
    # SE records the work even for exact matches beyond its publication count limit.
    covered = set(table["work"].drop_nulls())
    csv = client.download(pg.CATALOGUE)
    csv_hash = pg.store(raw, csv)
    rows = pg.select(csv, pl.read_parquet(catalogue), covered)
    selected = {
        "csv": csv_hash, "catalogue": se.digest(catalogue), "se": se.digest(se_data),
        "rows": rows,
    }
    se.atomic_write(proc / "reader-gutenberg-selection.json", se.compact(selected))
    return {"candidates": len(rows), "csv_sha256": csv_hash}


def _fetch(proc: Path, raw: Path, client: pg.Client) -> dict:
    selected, checksum = _selection(proc)
    fetched = []
    skipped = Counter()
    for row in selected["rows"]:
        try:
            pin = pg.fetch_edition(client, raw, row, selected["csv"])
        except (se.InvalidEdition, FileNotFoundError) as exc:
            skipped[str(exc)] += 1
            continue
        except pg.MirrorUnavailable:
            # One unreachable file must not stop the run; the next fetch retries it.
            skipped["mirror unavailable"] += 1
            continue
        fetched.append(row | pin)
    pins = {"selection": checksum, "rows": fetched}
    se.atomic_write(proc / "reader-gutenberg-pins.json", se.compact(pins))
    return {"editions": len(fetched), "skipped": dict(skipped), "selection_sha256": checksum}


def build_both(proc: Path, raw: Path, run_id: str) -> dict:
    pins, pg_hash = _pg_pins(proc)
    se_path = proc / "reader-editions.parquet"
    table = pl.read_parquet(se_path)
    admitted = table.filter(pl.col("decision") == "admitted")
    covered = set(table["work"].drop_nulls())
    dest = proc / "reader"
    dest.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=dest) as tmp:
        stage = Path(tmp)
        metrics = se.build(
            admitted.iter_rows(named=True), raw / "standardebooks", stage, run_id,
            _checksum(se_path),
        )
        index = json.loads((stage / "index.json").read_bytes())
        books = index["books"]
        total = metrics["bytes"]
        count = 0
        skipped = Counter(metrics["skipped"])
        for row in sorted(pins["rows"], key=lambda r: (-r["popularity"], r["work"], r["ebook"])):
            if count == PG_BOOKS or total == TOTAL_BYTES:
                break
            work = row["work"]
            if work in covered or work in books:
                continue
            directory = raw / "gutenberg"
            try:
                pg.check_rdf(pg.load(directory, row["rdf"]), row["ebook"])
                data, words = pg.convert(pg.load(directory, row["text"]), row)
            except se.InvalidEdition as exc:
                skipped[str(exc)] += 1
                continue
            if total + len(data) > TOTAL_BYTES:
                skipped["shared byte limit"] += 1
                continue
            sha = se.digest(data)
            se.atomic_write(stage / f"{sha}.json", data)
            books[work] = {"sha256": sha, "words": words, "title": row["title"]}
            total += len(data)
            count += 1
        index["gutenberg_pins"] = pg_hash
        for entry in books.values():
            path = stage / (entry["sha256"] + ".json")
            path.replace(dest / path.name)
        se.atomic_write(dest / "index.json", se.compact(index))
    return {"books": len(books), "bytes": total, "gutenberg": count, "skipped": dict(skipped)}


def export_reader(writer, proc: Path, works: set[str]) -> dict | None:
    path = proc / "reader/index.json"
    if path.is_file():
        index = json.loads(path.read_bytes())
        if "gutenberg_pins" in index:
            _, current = _pg_pins(proc)
            if index["gutenberg_pins"] != current:
                raise ValueError("Run reader build for the current Gutenberg pins")
    return se.export_reader(writer, proc, works)


def cli_reader(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak reader")
    parser.add_argument("action", choices=("select", "fetch", "build"))
    parser.add_argument("--source", choices=("standardebooks", "gutenberg"))
    args = parser.parse_args(argv)
    proc = paths.PROC
    if args.action == "build" and args.source:
        parser.error("build takes both sources")
    if args.action == "build":
        if not (proc / "reader-gutenberg-selection.json").exists():
            return se.cli_reader(["build"])
        with start_run("reader", "open", "build", "data", {"schema": 1}) as run:
            metrics = build_both(proc, paths.RAW, run.id)
            run.log(**metrics)
            print(json.dumps(metrics, sort_keys=True))
        return 0
    if args.source != "gutenberg":
        return se.cli_reader([args.action])
    raw = paths.RAW / "gutenberg"
    client = pg.Client.from_config(paths.CONFIG / "sources.toml", raw)
    with start_run("reader", "open", args.action, "data", {"source": "gutenberg"}) as run:
        operation = _select if args.action == "select" else _fetch
        metrics = operation(proc, raw, client)
        run.log(**metrics)
        print(json.dumps(metrics, sort_keys=True))
    return 0
