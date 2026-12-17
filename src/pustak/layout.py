"""Build catalogue maps and measure how well they preserve neighbourhoods."""

from __future__ import annotations

import argparse
import json
import os
import struct
import zlib
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal

import numpy as np
import polars as pl
from sklearn.cluster import MiniBatchKMeans
from sklearn.decomposition import PCA
from sklearn.manifold import trustworthiness
from threadpoolctl import threadpool_limits

from pustak import paths
from pustak.runs import start_run
from pustak.vectors import SOURCES, hybrid_vectors, vector_path

type Method = Literal["umap", "alt"]
MAX_COORD = 65535
MAX_TERMS = 8


def _catalogue() -> pl.DataFrame:
    return pl.read_parquet(paths.PROC / "catalogue.parquet", columns=["id", "genres", "subjects"])


def _short_label(term: str) -> str:
    if len(term) <= 28:
        return term
    return term[:29].rsplit(" ", 1)[0] if " " in term[:29] else ""


def _labels(coords: np.ndarray, cluster: np.ndarray, cat: pl.DataFrame | None) -> list[dict]:
    k = int(cluster.max()) + 1
    counts = [Counter() for _ in range(k)]
    spellings: dict[str, str] = {}
    if cat is not None:
        cat = cat.sort("id")
        if not np.array_equal(cat["id"].to_numpy(), np.arange(len(coords))):
            raise ValueError("Catalogue ids must align with item vectors")
        for group, (g, s) in zip(cluster, cat.select("genres", "subjects").iter_rows(), strict=True):
            keys = set()
            for term in (*(g or []), *(s or [])):
                if term and (display := " ".join(term.split())):
                    key = display.casefold()
                    keys.add(key)
                    spellings.setdefault(key, display)
            counts[group].update(keys)

    ranked = [sorted(group, key=lambda t: (-group[t], t)) for group in counts]
    leaders = [set(terms[:3]) for terms in ranked]
    # With many clusters, a term found in more than half of them describes none of them.
    spread = Counter(key for group in counts for key in group)
    generic = {key for key, n in spread.items() if k >= 5 and n * 2 > k} | {"general"}
    used: set[str] = set()
    labels = []
    for i, keys in enumerate(ranked):
        elsewhere = set().union(*leaders[:i], *leaders[i + 1:])
        label = ""
        for key in keys:
            short = _short_label(spellings[key])
            if key in elsewhere or key in generic or not short:
                continue
            first = short.split()[0].casefold().strip(".,:;-")
            if first and first not in used:
                label = short
                used.add(first)
                break
        if not label:
            label = f"Group {i + 1}"
        center = np.rint(coords[cluster == i].mean(axis=0)).astype(int)
        terms = [spellings[key] for key in keys if key not in generic][:MAX_TERMS]
        labels.append({"id": i, "label": label, "terms": terms, "center": center.tolist()})
    return labels


def _scale(points: np.ndarray) -> np.ndarray:
    values = np.asarray(points, dtype=np.float64)
    if not np.isfinite(values).all():
        raise ValueError("Layout contains nonfinite coordinates")
    span = np.ptp(values, axis=0)
    unit = np.divide(
        values - values.min(axis=0), span, out=np.zeros_like(values), where=span > 0
    )
    return np.rint(unit * MAX_COORD).astype(np.uint16)


def map_layout(
    vecs: np.ndarray, method: Method = "umap", seed: int = 0, *, cat: pl.DataFrame | None = None
) -> tuple[np.ndarray, np.ndarray, list[dict]]:
    """Return coordinates, dense cluster ids and labels indexed by cluster id."""
    vecs = np.asarray(vecs, dtype=np.float32)
    if vecs.ndim != 2 or min(vecs.shape) == 0 or not np.isfinite(vecs).all():
        raise ValueError("Layout needs a nonempty matrix of finite item vectors")
    if method not in ("umap", "alt"):
        raise ValueError(f"Unknown map method {method!r}")
    if cat is None and (paths.PROC / "catalogue.parquet").is_file():
        cat = _catalogue()
    dimensions = min(50, vecs.shape[1], len(vecs) - 1)
    points = np.zeros((len(vecs), 2), dtype=np.float32)
    if dimensions and np.any(vecs != vecs[0]):
        reduced = PCA(n_components=dimensions, random_state=seed).fit_transform(vecs)
        if method == "umap" and len(vecs) >= 3:
            from umap import UMAP

            points = UMAP(
                n_components=2, n_neighbors=min(30, len(vecs) - 1), min_dist=0.1,
                metric="cosine", random_state=seed, init="random", n_jobs=1,
            ).fit_transform(reduced)
        else:
            width = min(2, dimensions)
            points[:, :width] = reduced[:, :width]
    coords = _scale(points)
    k = min(40, len(np.unique(coords, axis=0)))
    with threadpool_limits(limits=1):
        assigned = MiniBatchKMeans(n_clusters=k, random_state=seed, n_init=3).fit_predict(
            coords.astype(np.float32)
        )
    _, indices = np.unique(assigned, return_inverse=True)
    cluster = indices.astype(np.uint16)
    return coords, cluster, _labels(coords, cluster, cat)


def trustworthiness_score(
    vecs: np.ndarray, coords: np.ndarray, n: int = 10000, seed: int = 0
) -> float:
    """Compare cosine neighbours in vector space with Euclidean map neighbours."""
    vecs, coords = np.asarray(vecs), np.asarray(coords)
    if vecs.ndim != 2 or coords.shape != (len(vecs), 2):
        raise ValueError("Expected one pair of coordinates per vector")
    count = min(n, len(vecs))
    if count < 3:
        raise ValueError("Trustworthiness needs at least three sampled items")
    rows = np.random.default_rng(seed).choice(len(vecs), count, replace=False)
    return float(trustworthiness(
        vecs[rows], coords[rows].astype(np.float64), metric="cosine",
        n_neighbors=min(5, (count - 1) // 2),
    ))


def _chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def render_png(coords: np.ndarray, cluster: np.ndarray, path: Path) -> None:
    """Draw one grayscale point per work on a white background."""
    coords, cluster = np.asarray(coords), np.asarray(cluster)
    if coords.shape != (len(cluster), 2) or cluster.ndim != 1:
        raise ValueError("Coordinates and cluster ids must align")
    size = 1024
    pixels = np.rint(coords.astype(np.float64) * ((size - 1) / MAX_COORD)).astype(int)
    if np.any(pixels < 0) or np.any(pixels >= size):
        raise ValueError("Coordinates are outside the map")
    # The first byte in each PNG scanline selects the identity filter.
    scanlines = np.full((size, size + 1), 255, dtype=np.uint8)
    scanlines[:, 0] = 0
    gray = (32 + 23 * cluster.astype(np.int64) % 160).astype(np.uint8)
    np.minimum.at(scanlines, (size - 1 - pixels[:, 1], 1 + pixels[:, 0]), gray)
    header = struct.pack(">IIBBBBB", size, size, 8, 0, 0, 0, 0)
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", header)
        + _chunk(b"IDAT", zlib.compress(scanlines.tobytes())) + _chunk(b"IEND", b"")
    )


def _save_map(track: str, coords: np.ndarray, cluster: np.ndarray, labels: list[dict]) -> None:
    # Both Linux build jobs share labels.json. Serialize their read-modify-write.
    import fcntl

    directory = paths.ensure(paths.ART / "map")
    with TemporaryDirectory(dir=directory) as tmp:
        stage = Path(tmp)
        np.savez_compressed(stage / "map.npz", coords=coords, cluster=cluster)
        target = directory / "labels.json"
        fd = os.open(directory, os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            by_track = json.loads(target.read_bytes()) if target.exists() else {}
            by_track[track] = labels
            payload = json.dumps(by_track, ensure_ascii=False, sort_keys=True, allow_nan=False)
            (stage / "labels.json").write_text(payload + "\n", encoding="utf-8")
            (stage / "map.npz").replace(directory / f"{track}.npz")
            (stage / "labels.json").replace(target)
        finally:
            os.close(fd)


def cli_layout(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak layout")
    parser.add_argument("--track", choices=("open", "goodreads"), required=True)
    parser.add_argument("--vectors", choices=SOURCES)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--png-dir", type=Path, default=paths.ART / "map")
    args = parser.parse_args(argv)
    vectors = args.vectors or hybrid_vectors(args.track)
    vecs = np.load(vector_path(args.track, vectors), mmap_mode="r")
    cat = _catalogue()
    layouts = {}
    scores = {}
    for method in ("umap", "alt"):
        coords, cluster, labels = map_layout(vecs, method, args.seed, cat=cat)
        scores[method] = trustworthiness_score(vecs, coords, seed=args.seed)
        render_png(coords, cluster, labels=labels, path=args.png_dir / f"{args.track}-{method}.png") if False else render_png(
            coords, cluster, args.png_dir / f"{args.track}-{method}.png"
        )
        layouts[method] = coords, cluster, labels
    chosen = max(scores, key=scores.get)
    _save_map(args.track, *layouts[chosen])
    config = {
        "sample": min(10000, len(vecs)), "methods": list(scores), "chosen_method": chosen,
        "vectors": vectors,
    }
    run = start_run("layout", args.track, "layout", "measure", config, seeds={"seed": args.seed})
    run.log(
        **{f"{method}.trustworthiness": value for method, value in scores.items()},
        chosen_method=chosen,
    )
    print(run.finish())
    return 0
