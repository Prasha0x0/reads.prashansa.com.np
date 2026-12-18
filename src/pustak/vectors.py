"""Resolve the catalogue vector source for a track.

Recommendations use the item vectors of each version (`base` or `finetuned`). Mood search
uses one shared `mood` space for both versions. Its item vectors and its encoder do not
depend on the track.
"""

from __future__ import annotations

from pathlib import Path

from pustak import paths
from pustak.cf import latest_tune_run

SOURCES = ("base", "finetuned")
MOOD = "mood"
QUERY_SOURCES = (*SOURCES, MOOD)


def vector_path(track: str, vectors: str) -> Path:
    if vectors == MOOD:
        return paths.ART / "vectors" / "mood.npy"
    if vectors not in SOURCES:
        raise ValueError(f"Unknown vector source {vectors!r}. Choose base, finetuned or mood.")
    return paths.ART / "vectors" / f"{track}-{vectors}.npy"


def mood_encoder() -> Path:
    """The sentence-transformers directory that produced the mood item vectors."""
    return paths.ART / "encoder-mood"


def hybrid_vectors(track: str) -> str:
    try:
        run = latest_tune_run(track, "pustak-hybrid")
    except FileNotFoundError:
        return "finetuned"
    return run["metrics"]["best_params"].get("vectors", "finetuned")
