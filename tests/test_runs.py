from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import polars as pl
import pytest

from pustak import paths, runs
from pustak.runs import iter_runs, load_run, start_run


def test_run_roundtrip(tmp_path: Path) -> None:
    config = {"k": 20}
    run = start_run(
        "eval", "open", "toppop", "baseline", config,
        split_sha256="a" * 64,
        data_versions={"catalogue": "fixture"},
        seeds=[42],
        runs_dir=tmp_path,
    )
    run.log(users=np.int64(3))
    run.log(**{"ndcg@20": np.float64(0.1)})
    directory = run.finish()
    record = load_run(directory / "run.json")
    assert {
        "id", "kind", "track", "model", "role", "config", "config_sha256",
        "git_commit", "git_dirty", "data_versions", "split_sha256",
        "seeds", "started", "finished", "duration_s", "metrics",
    } <= record.keys()
    assert record["metrics"] == {"users": 3, "ndcg@20": 0.1}
    assert record["id"] == directory.name
    assert record["config"] == config
    assert record["data_versions"] == {"catalogue": "fixture"}
    assert record["split_sha256"] == "a" * 64
    assert record["seeds"] == [42]
    started = datetime.fromisoformat(record["started"])
    finished = datetime.fromisoformat(record["finished"])
    assert started.utcoffset() == finished.utcoffset() == UTC.utcoffset(None)
    assert record["duration_s"] == pytest.approx((finished - started).total_seconds())


def test_run_refuses_overwrite(tmp_path: Path) -> None:
    run = start_run("data", "open", "catalogue", "data", {}, runs_dir=tmp_path)
    path = run.finish() / "run.json"
    original = path.read_bytes()
    with pytest.raises(RuntimeError):
        run.finish()
    assert path.read_bytes() == original


def test_release_records_use_portable_paths() -> None:
    records = Path(__file__).resolve().parents[1] / "measurements" / "runs"
    private_root = re.compile(r"(?:/(?:home|Users)/|[A-Za-z]:[\\/]+Users[\\/]+)", re.I)
    for path in records.glob("*/run.json"):
        if private_root.search(path.read_text(encoding="utf-8")):
            pytest.fail(f"Private filesystem path in {path.relative_to(records.parent.parent)}")


def test_run_omits_machine_identity(tmp_path: Path) -> None:
    run = start_run("site", "open", "browser", "measure", {}, runs_dir=tmp_path)
    assert "host" not in load_run(run.finish())


def test_public_paths_match_recorded_config_digest(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(paths, "ROOT", tmp_path)
    local = tmp_path / "site" / "dist"
    personal = Path.home() / "books.csv"
    with pytest.raises(FileNotFoundError):
        with start_run("site", "site", "measure", "measure", {"dist": local},
                       runs_dir=tmp_path / "runs") as run:
            run.log(problems=[f"Missing {personal}"])
            raise FileNotFoundError(f"Missing {local}")
    saved = load_run(run.dir)
    assert saved["config"] == {"dist": f".{os.sep}site{os.sep}dist"}
    canonical = json.dumps(saved["config"], sort_keys=True, separators=(",", ":"))
    assert saved["config_sha256"] == hashlib.sha256(canonical.encode()).hexdigest()
    assert saved["metrics"]["problems"] == [f"Missing ~{os.sep}books.csv"]
    assert str(tmp_path) not in saved["error"]


def test_run_ids_and_config_hash(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    instant = datetime(2026, 1, 2, 3, 4, tzinfo=UTC)

    class FixedTime(datetime):
        @classmethod
        def now(cls, tz=None) -> datetime:
            return instant.astimezone(tz)

    monkeypatch.setattr(runs, "datetime", FixedTime)
    monkeypatch.setattr(paths, "RUNS", tmp_path)
    configs = [{"z": 2, "a": 1}, {"a": 1, "z": 2}, {"z": 2, "a": 1}]
    digest = hashlib.sha256(b'{"a":1,"z":2}').hexdigest()
    ids = []
    for config in configs:
        run = start_run("eval", "open", "knn", "candidate", config)
        assert load_run(run.finish())["config_sha256"] == digest
        ids.append(run.id)
    assert re.fullmatch(r"eval-open-knn-\d{8}T\d{4}-[0-9a-f]{7}", ids[0])
    base = f"eval-open-knn-20260102T0304-{digest[:7]}"
    assert ids == [base, base + "-2", base + "-3"]
    start_run("unfinished", "open", "knn", "candidate", {})
    assert [record["id"] for record in iter_runs()] == ids


def test_save_table(tmp_path: Path) -> None:
    frame = pl.DataFrame({"item": [0, 1], "count": [3, 7]})
    run = start_run("data", "open", "counts", "data", {}, runs_dir=tmp_path)
    path = run.save_table("counts", frame)
    assert path == run.finish() / "counts.parquet"
    assert pl.read_parquet(path).equals(frame)


def test_context_finishes_on_exit(tmp_path: Path) -> None:
    with start_run("eval", "open", "knn", "candidate", {}, runs_dir=tmp_path) as run:
        run.log(count=1)
        with pytest.raises(TypeError):
            run.log(count=2, invalid=object())
        assert list(iter_runs(tmp_path)) == []
    assert load_run(run.dir)["metrics"] == {"count": 1}


def test_context_records_exception(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="missing rows"):
        with start_run("data", "open", "catalogue", "data", {}, runs_dir=tmp_path) as run:
            run.log(rows=0)
            raise ValueError("missing rows")
    record = load_run(run.dir)
    assert "missing rows" in record["error"]
    assert record["finished"]
    assert record["metrics"] == {"rows": 0}


def test_missing_git(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", str(tmp_path))
    run = start_run("eval", "open", "knn", "historical", {}, runs_dir=tmp_path)
    record = load_run(run.finish())
    assert record["git_commit"] is None
    assert record["git_dirty"] is None
