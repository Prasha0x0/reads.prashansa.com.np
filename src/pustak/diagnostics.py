"""Measure the interactions available for one catalogue track."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import polars as pl

from pustak import paths
from pustak.runs import start_run


def _split_metadata(track: str) -> tuple[dict, str | None]:
    directory = paths.PROC / f"split-{track}"
    if not directory.is_dir():
        return {}, None
    meta = json.loads((directory / "meta.json").read_bytes())
    if meta["track"] != track:
        raise ValueError(f"Expected a {track} split, found {meta['track']}")
    registry = paths.CONFIG / "splits.json"
    digest = json.loads(registry.read_bytes()).get(track) if registry.is_file() else None
    return {"order_checked": meta["order_checked"], "t_cut": meta["t_cut"]}, digest


def diagnostics(track: str) -> dict:
    if track not in {"open", "goodreads"}:
        raise ValueError(f"Unknown track {track!r}")
    interactions_path = paths.PROC / f"interactions-{track}.parquet"
    catalogue_path = paths.PROC / "catalogue.parquet"
    events = pl.scan_parquet(interactions_path).select("user", "item")

    # A pair with several events counts once in the repeat-rate denominator.
    histories = (
        events.group_by("user", "item")
        .len(name="events")
        .group_by("user")
        .agg(
            pl.col("events").sum().alias("history"),
            pl.len().alias("pairs"),
            (pl.col("events") > 1).sum().alias("repeated"),
        )
    )
    users, count, pairs, repeated, median = histories.select(
        pl.len(),
        pl.col("history").cast(pl.UInt64).sum(),
        pl.col("pairs").cast(pl.UInt64).sum(),
        pl.col("repeated").cast(pl.UInt64).sum(),
        pl.col("history").median().alias("median"),
    ).collect(engine="streaming").row(0)

    frequencies = events.group_by("item").len().collect(engine="streaming")
    items = frequencies.height
    head_size = (items + 4) // 5
    head_count = int(frequencies["len"].top_k(head_size).cast(pl.UInt64).sum()) if items else 0

    catalogue = pl.scan_parquet(catalogue_path).select("id").collect()
    text_only = catalogue.join(frequencies, left_on="id", right_on="item", how="anti").height
    metrics = {
        "users": users,
        "items": items,
        "interactions": count,
        "density": pairs / (users * items) if users and items else 0.0,
        "long_tail_share": (count - head_count) / count if count else 0.0,
        "repeat_rate": repeated / pairs if pairs else 0.0,
        "median_history_length": median if median is not None else 0.0,
        "text_only_share": text_only / catalogue.height if catalogue.height else 0.0,
    }
    split_info, digest = _split_metadata(track)
    config = {
        "interactions_file": Path(interactions_path).name,
        "catalogue_file": catalogue_path.name,
        "head_fraction": 0.2,
        "split": split_info,
    }
    with start_run("data", track, "diagnostics", "data", config, split_sha256=digest) as run:
        run.log(**metrics)
    return metrics


def cli_diagnostics(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak diagnostics")
    parser.add_argument("--track", choices=("open", "goodreads"), required=True)
    args = parser.parse_args(argv)
    diagnostics(args.track)
    return 0
