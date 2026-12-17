"""Resolve the catalogue vector source for a track."""

from __future__ import annotations

from pathlib import Path

from pustak import paths
from pustak.cf import latest_tune_run

SOURCES = ("base", "finetuned")


def vector_path(track: str, vectors: str) -> Path:
    if vectors not in SOURCES:
        raise ValueError(f"Unknown vector source {vectors!r}. Choose base or finetuned.")
    return paths.ART / "vectors" / f"{track}-{vectors}.npy"


def hybrid_vectors(track: str) -> str:
    try:
        run = latest_tune_run(track, "pustak-hybrid")
    except FileNotFoundError:
        return "finetuned"
    return run["metrics"]["best_params"].get("vectors", "finetuned")
