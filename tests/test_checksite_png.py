from __future__ import annotations

import hashlib
from pathlib import Path

from pustak.checksite import _model


def test_map_image_needs_a_matching_hash(tmp_path: Path) -> None:
    data = b"\x89PNG\r\n\x1a\nmap"
    digest = hashlib.sha256(data).hexdigest()[:10]
    good = tmp_path / "open" / f"map.{digest}.png"
    bad = tmp_path / "open" / "map.0000000000.png"
    good.parent.mkdir()
    good.write_bytes(data)
    bad.write_bytes(data)
    problems: list[str] = []
    _model(good, tmp_path, len(data), problems)
    assert problems == []
    _model(bad, tmp_path, len(data), problems)
    assert problems and "mismatch" in problems[0]
