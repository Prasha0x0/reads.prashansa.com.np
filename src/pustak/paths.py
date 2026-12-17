from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(os.environ.get("PUSTAK_ROOT", Path.cwd()))
DATA = Path(os.environ.get("PUSTAK_DATA", ROOT / "data"))
RAW = DATA / "raw"
PROC = DATA / "proc"
ART = ROOT / "artifacts"
RUNS = ROOT / "measurements" / "runs"
CONFIG = ROOT / "config"


def ensure(p: Path) -> Path:
    p.mkdir(parents=True, exist_ok=True)
    return p
