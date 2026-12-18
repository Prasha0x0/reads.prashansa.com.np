from __future__ import annotations

from pathlib import Path

from pustak.encoder import CHECKPOINT_FILES, complete_checkpoint


def _checkpoint(root: Path, step: int, files: tuple[str, ...]) -> Path:
    path = root / f"checkpoint-{step}"
    path.mkdir(parents=True)
    for name in files:
        (path / name).write_text("{}", encoding="utf-8")
    return path


def test_newest_complete_checkpoint_wins_and_partial_ones_go(tmp_path: Path) -> None:
    good = _checkpoint(tmp_path, 300, CHECKPOINT_FILES)
    partial = _checkpoint(tmp_path, 600, ("model.safetensors", "modules.json", "optimizer.pt"))
    (tmp_path / "training.json").write_text("{}", encoding="utf-8")
    assert complete_checkpoint(tmp_path) == str(good)
    assert not partial.exists()
    assert (tmp_path / "training.json").exists()


def test_no_checkpoint_means_a_fresh_start(tmp_path: Path) -> None:
    _checkpoint(tmp_path, 50, ("model.safetensors",))
    assert complete_checkpoint(tmp_path) is None
    assert complete_checkpoint(tmp_path / "missing") is None
