from __future__ import annotations

import hashlib
import json
import os
import subprocess
from collections.abc import Iterator
from datetime import UTC, datetime
from itertools import count
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from types import TracebackType
from typing import Any, Literal, Self

import numpy as np
import polars as pl

from pustak import paths

type Role = Literal["baseline", "candidate", "historical", "data", "measure"]


def _git(*args: str) -> bytes | None:
    try:
        return subprocess.run(
            ["git", *args],
            cwd=paths.ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=True,
            timeout=5,
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None


def _component(value: str) -> str:
    if not value or value in {".", ".."} or "/" in value or "\\" in value or "\0" in value:
        raise ValueError(f"Expected one file name component, got {value!r}")
    return value


def _scalar(value: Any) -> Any:
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.floating):
        return float(value)
    if isinstance(value, np.generic):
        return value.item()
    raise TypeError(f"{type(value).__name__} cannot be stored in JSON")


def _public_paths(value: Any) -> Any:
    roots = ((paths.ROOT.resolve(), "."), (Path.home(), "~"))
    prefixes = [(str(root), label) for root, label in roots if root != Path(root.anchor)]

    def clean(item: Any) -> Any:
        if isinstance(item, str):
            for prefix, label in prefixes:
                if item == prefix:
                    return label
                item = item.replace(prefix + os.sep, label + os.sep)
        elif isinstance(item, dict):
            return {key: clean(val) for key, val in item.items()}
        elif isinstance(item, list):
            return [clean(val) for val in item]
        return item

    return clean(value)


class Run:
    def __init__(self, directory: Path, record: dict[str, Any], started: datetime) -> None:
        self.dir = directory
        self._record = record
        self._started = started
        self._finished = False
        self._lock = Lock()

    @property
    def id(self) -> str:
        return self.dir.name

    def _check_open(self) -> None:
        if self._finished:
            raise RuntimeError(f"Run {self.id} already finished")

    def log(self, **metrics: Any) -> None:
        with self._lock:
            self._check_open()
            values = json.loads(json.dumps(metrics, default=_scalar, allow_nan=False))
            self._record["metrics"].update(values)

    def save_table(self, name: str, df: pl.DataFrame) -> Path:
        with self._lock:
            self._check_open()
            path = self.dir / f"{_component(name)}.parquet"
            with NamedTemporaryFile(dir=self.dir, delete=False) as tmp:
                staging = Path(tmp.name)
            try:
                df.write_parquet(staging)
                staging.replace(path)
            finally:
                staging.unlink(missing_ok=True)
            return path

    def finish(self) -> Path:
        with self._lock:
            self._check_open()
            finished = datetime.now(UTC)
            record = {
                **self._record,
                "finished": finished.isoformat(),
                "duration_s": (finished - self._started).total_seconds(),
            }
            with NamedTemporaryFile(dir=self.dir, delete=False) as tmp:
                staging = Path(tmp.name)
            try:
                payload = json.dumps(_public_paths(record), indent=2, ensure_ascii=False, allow_nan=False)
                staging.write_text(payload + "\n", encoding="utf-8")
                staging.replace(self.dir / "run.json")
            finally:
                staging.unlink(missing_ok=True)
            self._finished = True
            return self.dir

    def __enter__(self) -> Self:
        self._check_open()
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        if not self._finished:
            if exc is not None:
                self._record["error"] = f"{type(exc).__name__}: {exc}"
            self.finish()


def start_run(
    kind: str,
    track: str,
    model: str,
    role: Role,
    config: dict,
    *,
    split_sha256: str | None = None,
    data_versions: dict | None = None,
    seeds: dict | list[int] | None = None,
    runs_dir: Path | None = None,
) -> Run:
    for component in (kind, track, model):
        _component(component)
    public_config = _public_paths(json.loads(json.dumps(config, default=str)))
    canonical = json.dumps(public_config, sort_keys=True, separators=(",", ":"))
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    started = datetime.now(UTC)
    base = f"{kind}-{track}-{model}-{started:%Y%m%dT%H%M}-{digest[:7]}"
    commit = _git("rev-parse", "HEAD")
    status = _git("status", "--porcelain")
    record = {
        "kind": kind,
        "track": track,
        "model": model,
        "role": role,
        "config": public_config,
        "config_sha256": digest,
        "git_commit": commit.decode("ascii", errors="replace") if commit else None,
        "git_dirty": bool(status) if status is not None else None,
        "data_versions": json.loads(json.dumps(data_versions or {}, default=_scalar)),
        "split_sha256": split_sha256,
        "seeds": json.loads(json.dumps({} if seeds is None else seeds, default=_scalar)),
        "started": started.isoformat(),
        "metrics": {},
    }
    parent = paths.ensure(paths.RUNS if runs_dir is None else Path(runs_dir))
    for number in count(1):
        directory = parent / (base if number == 1 else f"{base}-{number}")
        try:
            directory.mkdir()
        except FileExistsError:
            continue
        record["id"] = directory.name
        return Run(directory, record, started)


def load_run(path: Path) -> dict:
    path = Path(path)
    if path.is_dir():
        path = path / "run.json"
    return json.loads(path.read_text(encoding="utf-8"))


def iter_runs(runs_dir: Path | None = None) -> Iterator[dict]:
    parent = paths.RUNS if runs_dir is None else Path(runs_dir)
    records = (load_run(path) for path in parent.glob("*/run.json"))
    yield from sorted(records, key=lambda record: record["id"])
