from __future__ import annotations

import json
from pathlib import Path

import polars as pl
import pytest

from pustak import paths
from pustak.diagnostics import cli_diagnostics, diagnostics
from pustak.runs import iter_runs


@pytest.fixture
def proc(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "proc"
    directory.mkdir()
    monkeypatch.setattr(paths, "PROC", directory)
    monkeypatch.setattr(paths, "RUNS", tmp_path / "runs")
    monkeypatch.setattr(paths, "CONFIG", tmp_path / "config")
    catalogue = pl.DataFrame({"id": range(8)}, schema={"id": pl.Int32})
    catalogue.write_parquet(directory / "catalogue.parquet")
    return directory


def test_diagnostics_counts_before_deduplication(proc: Path) -> None:
    frame = pl.DataFrame(
        {"user": [0, 0, 0, 0, 1, 1, 1], "item": [0, 0, 0, 1, 2, 3, 4]},
        schema={"user": pl.Int32, "item": pl.Int32},
    )
    frame.write_parquet(proc / "interactions-open.parquet")
    directory = proc / "split-open"
    directory.mkdir()
    (directory / "meta.json").write_text(
        json.dumps({"track": "open", "order_checked": False, "t_cut": None}), encoding="utf-8"
    )
    paths.CONFIG.mkdir()
    (paths.CONFIG / "splits.json").write_text(json.dumps({"open": "f" * 64}), encoding="utf-8")

    metrics = diagnostics("open")
    assert metrics == pytest.approx({
        "users": 2, "items": 5, "interactions": 7, "density": 5 / 10,
        "repeat_rate": 1 / 5, "long_tail_share": 4 / 7,
        "median_history_length": 3.5, "text_only_share": 3 / 8,
    })
    record, = iter_runs()
    assert record["kind"] == record["role"] == "data"
    assert record["model"] == "diagnostics"
    assert record["metrics"] == metrics
    assert record["config"]["split"] == {"order_checked": False, "t_cut": None}
    assert record["split_sha256"] == "f" * 64


@pytest.mark.parametrize("empty", [False, True])
def test_diagnostics_without_split(proc: Path, empty: bool) -> None:
    frame = pl.DataFrame({"user": [4], "item": [3]}, schema={"user": pl.Int32, "item": pl.Int32})
    if empty:
        frame = frame.clear()
    frame.write_parquet(proc / "interactions-goodreads.parquet")
    assert cli_diagnostics(["--track", "goodreads"]) == 0
    record, = iter_runs()
    assert record["split_sha256"] is None
    metrics = record["metrics"]
    assert metrics["repeat_rate"] == 0
    assert metrics["long_tail_share"] == 0
    assert metrics["text_only_share"] == (1 if empty else 7 / 8)
    assert metrics["density"] == (0 if empty else 1)
