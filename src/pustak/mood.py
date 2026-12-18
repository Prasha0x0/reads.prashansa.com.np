"""Prepare mood search rows and rank them with the arithmetic used by the site."""

from __future__ import annotations

import hashlib
import json
import subprocess
from collections.abc import Iterator, Sequence
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np

from pustak import artifacts as wire

Projection = tuple[np.ndarray, np.ndarray]
PCA_FILE = "pca.npz"
QUANTIZATION = "int8-float16"


def vector_digest(vectors: np.ndarray) -> str:
    """Hash the shape, dtype and C-order bytes of the actual input array."""
    digest = hashlib.sha256()
    digest.update(json.dumps([vectors.shape, vectors.dtype.str]).encode("ascii"))
    for start in range(0, len(vectors), 4096):
        digest.update(np.ascontiguousarray(vectors[start:start + 4096]).view(np.uint8))
    return digest.hexdigest()


def save_pca(directory: Path, projection: Projection | None, **meta: object) -> None:
    path = Path(directory) / PCA_FILE
    if projection is None:
        path.unlink(missing_ok=True)
        return
    mean, components = projection
    with NamedTemporaryFile(dir=path.parent, suffix=".npz", delete=False) as stream:
        pending = Path(stream.name)
    try:
        np.savez(
            pending, mean=np.asarray(mean, dtype="<f4"),
            components=np.asarray(components, dtype="<f4"),
            meta=np.frombuffer(json.dumps(meta, sort_keys=True).encode("utf-8"), dtype=np.uint8),
        )
        pending.replace(path)
    finally:
        pending.unlink(missing_ok=True)


def load_pca(directory: Path, *, vector_sha256: str | None = None) -> Projection | None:
    path = Path(directory) / PCA_FILE
    try:
        stream = path.open("rb")
    except FileNotFoundError:
        return None
    with stream, np.load(stream, allow_pickle=False) as stored:
        mean = stored["mean"].astype(np.float32)
        components = stored["components"].astype(np.float32)
        if vector_sha256 is not None:
            meta = json.loads(stored["meta"].tobytes()) if "meta" in stored else {}
            if meta.get("vector_sha256") != vector_sha256:
                raise ValueError("Re-fit the mood PCA on the current mood vectors")
    if (mean.ndim != 1 or components.ndim != 2 or components.shape[1] != mean.size
            or not 0 < len(components) <= mean.size):
        raise ValueError(f"Invalid projection in {path}")
    if not (np.isfinite(mean).all() and np.isfinite(components).all()):
        raise ValueError(f"Nonfinite projection in {path}")
    return mean, components


def normalize(vectors: np.ndarray) -> np.ndarray:
    lengths = np.linalg.norm(vectors, axis=1, keepdims=True)
    return np.divide(vectors, lengths, out=np.zeros_like(vectors), where=lengths > 0)


def project(vectors: np.ndarray, projection: Projection | None) -> np.ndarray:
    """Project float32 book rows before packing. Preserve zero rows."""
    x = np.asarray(vectors, dtype=np.float32)
    if projection is None:
        return normalize(x)
    mean, components = projection
    if x.ndim != 2 or x.shape[1] != mean.size or components.shape[1] != mean.size:
        raise ValueError("Projection and vector widths differ")
    out = (x - mean) @ components.T
    out[~x.any(axis=1)] = 0
    return normalize(out.astype(np.float32, copy=False))


def mood_parts(
    vectors: np.ndarray, projection: Projection | None,
) -> Iterator[tuple[int, int, np.ndarray, np.ndarray]]:
    from pustak.encoder import quantize_int8

    width = vectors.shape[1] if projection is None else len(projection[1])
    for a, b in wire.ranges(len(vectors), width):
        rows = project(project(vectors[a:b], None), projection)
        packed, scales = quantize_int8(rows)
        yield a, b, packed, np.asarray(scales, dtype="<f2").reshape(-1)


def browser_encode(site: Path, texts: Sequence[str], width: int) -> dict[str, np.ndarray]:
    """Run the site's installed tokenizer and pooling code on the exported tables."""
    unique = list(dict.fromkeys(texts))
    if not unique:
        return {}
    script = Path(__file__).resolve().parents[2] / "site/scripts/encode-mood.mjs"
    result = subprocess.run(
        ["node", str(script), str(site.resolve())], check=True,
        input=json.dumps(unique, ensure_ascii=False).encode("utf-8"), stdout=subprocess.PIPE,
    )
    rows = np.frombuffer(result.stdout, dtype="<f4").reshape(len(unique), width)
    return dict(zip(unique, rows, strict=True))


def browser_project(vectors: np.ndarray, projection: Projection | None) -> np.ndarray:
    """Apply the worker's ordered double sums and float32 stores."""
    x = np.asarray(vectors, dtype=np.float32)
    if projection is None:
        out = x.copy()
    else:
        mean, components = projection
        sums = np.zeros((len(x), len(components)), dtype=np.float64)
        for j in range(x.shape[1]):
            centered = x[:, j:j + 1].astype(np.float64) - float(mean[j])
            sums += centered * components[:, j]
        out = sums.astype(np.float32)
        out[~x.any(axis=1)] = 0
    squared = np.zeros(len(out), dtype=np.float64)
    for j in range(out.shape[1]):
        column = out[:, j].astype(np.float64)
        squared += column * column
    length = np.sqrt(squared)[:, None]
    return np.divide(out, length, out=out, where=length > 0)


class MoodRows:
    def __init__(self, vectors: np.ndarray, projection: Projection | None):
        self.projection = projection
        width = vectors.shape[1] if projection is None else len(projection[1])
        self.rows = np.empty((len(vectors), width), dtype=np.int8)
        self.scales = np.empty(len(vectors), dtype=np.float16)
        for a, b, rows, scales in mood_parts(vectors, projection):
            self.rows[a:b] = rows
            self.scales[a:b] = scales

    def rank(self, vectors: np.ndarray, ids: np.ndarray, cutoff: int) -> list[np.ndarray]:
        vectors = browser_project(vectors, self.projection)
        result = []
        for query in vectors:
            if not query.any():
                result.append(ids[:0])
                continue
            scores = np.empty(len(ids), dtype=np.float64)
            for start in range(0, len(ids), 16384):
                block = ids[start:start + 16384]
                rows = self.rows[block]
                dots = np.zeros(len(block), dtype=np.float64)
                for j, value in enumerate(query):
                    dots += rows[:, j].astype(np.float64) * float(value)
                scores[start:start + len(block)] = dots * self.scales[block]
            result.append(ids[np.argsort(-scores, kind="stable")[:cutoff]])
        return result
