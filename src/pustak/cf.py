"""Shared fold-in and sparse neighbour operations."""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZipFile

import numpy as np
from scipy import sparse

from pustak import paths
from pustak.models.base import BaseRecommender
from pustak.runs import iter_runs


class FeedbackModel(BaseRecommender):
    """Convert stored ratings to the preferences used during scoring."""

    def set_feedback(self, min_weight: float, neg_weight: float) -> None:
        if not np.isfinite(min_weight) or min_weight <= 0:
            raise ValueError("min_weight must be positive and finite")
        if not np.isfinite(neg_weight) or neg_weight < 0:
            raise ValueError("neg_weight must be nonnegative and finite")
        self.min_weight = min_weight
        self.neg_weight = neg_weight

    def feedback(self, foldin: sparse.csr_matrix) -> sparse.csr_matrix:
        x = sparse.csr_matrix(foldin, dtype=np.float32, copy=True)
        x.sum_duplicates()
        ratings = x.data
        negative = (ratings < 0) | (ratings == 1) | (ratings == 2)
        x.data = np.select(
            [ratings >= self.min_weight, negative], [1.0, -self.neg_weight], default=0.0
        ).astype(np.float32)
        x.eliminate_zeros()
        return x


class NeighbourModel(FeedbackModel):
    similarity: sparse.csr_matrix

    def scores(self, foldin: sparse.csr_matrix) -> np.ndarray:
        return (self.feedback(foldin) @ self.similarity).toarray()


def topk_rows(m: sparse.csr_matrix | np.ndarray, k: int) -> sparse.csr_matrix:
    """Keep the k largest nonzero weights per row. Lower column ids win ties."""
    if k < 0:
        raise ValueError("k must be nonnegative")
    m = sparse.csr_matrix(m, dtype=np.float32, copy=True)
    m.sum_duplicates()
    m.eliminate_zeros()
    if k == 0:
        return sparse.csr_matrix(m.shape, dtype=np.float32)
    lengths = np.diff(m.indptr)
    if np.all(lengths <= k):
        return m

    offsets = np.zeros(m.shape[0] + 1, dtype=np.int64)
    np.cumsum(np.minimum(lengths, k), dtype=np.int64, out=offsets[1:])
    indices = np.empty(offsets[-1], dtype=m.indices.dtype)
    data = np.empty(offsets[-1], dtype=np.float32)
    for row, length in enumerate(lengths):
        start, end = m.indptr[row:row + 2]
        values = m.data[start:end]
        cols = m.indices[start:end]
        if length > k:
            cutoff = np.partition(values, length - k)[length - k]
            above = np.flatnonzero(values > cutoff)
            tied = np.flatnonzero(values == cutoff)[:k - above.size]
            keep = np.sort(np.concatenate((above, tied)))
            cols, values = cols[keep], values[keep]
        dest = slice(offsets[row], offsets[row + 1])
        indices[dest] = cols
        data[dest] = values
    return sparse.csr_matrix((data, indices, offsets), shape=m.shape)


def neighbour_blocks(
    n_items: int,
    k: int,
    compute: Callable[[int, int], sparse.csr_matrix | np.ndarray],
) -> sparse.csr_matrix:
    """Compute outgoing weights for a block of source items and prune immediately."""
    if k < 0:
        raise ValueError("k must be nonnegative")
    if n_items == 0 or k == 0:
        return sparse.csr_matrix((n_items, n_items), dtype=np.float32)
    width = max(1, min(256, 2_000_000 // n_items))
    blocks = []
    for start in range(0, n_items, width):
        stop = min(start + width, n_items)
        block = sparse.csr_matrix(compute(start, stop), dtype=np.float32)
        block.setdiag(0, k=start)
        blocks.append(topk_rows(block, k))
    return sparse.vstack(blocks, format="csr")


def S_from(model: BaseRecommender, k: int) -> sparse.csr_matrix:
    """Return neighbour weights indexed by catalogue id on both axes."""
    from pustak.models.ease import EASE
    from pustak.models.sansa_model import SANSA

    if isinstance(model, NeighbourModel):
        return topk_rows(model.similarity, k)
    if isinstance(model, SANSA):
        return neighbour_blocks(
            model.w1.shape[0], k, lambda start, stop: model.w1[start:stop] @ model.w2
        )
    if isinstance(model, EASE):
        compact = neighbour_blocks(
            model.candidates.size, k, lambda start, stop: model.B[start:stop]
        ).tocoo()
        ids = model.candidates
        return sparse.csr_matrix(
            (compact.data, (ids[compact.row], ids[compact.col])),
            shape=(model.n_items, model.n_items),
        )
    raise TypeError(f"{type(model).__name__} has no item-to-item weights")


def latest_tune_run(track: str, model: str, runs_dir: Path | None = None) -> dict:
    matching = (
        run for run in iter_runs(runs_dir)
        if run["kind"] == "tune" and run["track"] == track and run["model"] == model
        and run.get("finished") and "error" not in run
        and run.get("role") != "historical"
    )
    latest = max(matching, key=lambda r: (r["finished"], r["id"]), default=None)
    if latest is None:
        raise FileNotFoundError(f"No completed tune run for {model!r} on track {track!r}")
    if not isinstance(latest["metrics"].get("best_params"), dict):
        raise ValueError(f"Tune run {latest['id']} is missing best_params")
    return latest


def save_S(path: Path, S: sparse.csr_matrix, *, cache_key: bytes = b"") -> Path:
    """Publish a SciPy sparse archive with optional provenance in its ZIP comment."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, suffix=".npz", delete=False) as tmp:
        pending = Path(tmp.name)
    try:
        sparse.save_npz(pending, sparse.csr_matrix(S, dtype=np.float32))
        if cache_key:
            with ZipFile(pending, "a") as archive:
                archive.comment = cache_key
        pending.replace(path)
    finally:
        pending.unlink(missing_ok=True)
    return path


def load_S(path: Path) -> sparse.csr_matrix:
    return sparse.csr_matrix(sparse.load_npz(path), dtype=np.float32)


_SUPPORT_CACHE: dict[tuple, np.ndarray] = {}


def co_readers(S: sparse.csr_matrix, train: sparse.csr_matrix) -> np.ndarray:
    """Count the training readers that read both books of every stored link of S (aligned with S.data)."""
    S = sparse.csr_matrix(S)
    key = (S.shape, S.nnz, hashlib.sha256(np.ascontiguousarray(S.indices)).hexdigest(),
           train.shape, train.nnz, hashlib.sha256(np.ascontiguousarray(train.indptr)).hexdigest())
    if key in _SUPPORT_CACHE:
        return _SUPPORT_CACHE[key]
    by_item = sparse.csc_matrix(train)
    by_item.sort_indices()
    pointers, readers = by_item.indptr, by_item.indices
    rows = np.repeat(np.arange(S.shape[0]), np.diff(S.indptr))
    counts = np.zeros(S.nnz, dtype=np.int32)
    for n, (i, j) in enumerate(zip(rows, S.indices, strict=True)):
        a = readers[pointers[i]:pointers[i + 1]]
        b = readers[pointers[j]:pointers[j + 1]]
        if a.size > b.size:
            a, b = b, a
        if a.size:
            found = np.searchsorted(b, a)
            counts[n] = np.count_nonzero(b[np.minimum(found, b.size - 1)] == a)
    _SUPPORT_CACHE.clear()
    _SUPPORT_CACHE[key] = counts
    return counts


def with_min_support(
    S: sparse.csr_matrix, train: sparse.csr_matrix, min_support: int
) -> sparse.csr_matrix:
    """Drop links that fewer than min_support training readers share; 1 keeps every link."""
    if min_support <= 1:
        return S
    S = sparse.csr_matrix(S, copy=True)
    S.data[co_readers(S, train) < min_support] = 0
    S.eliminate_zeros()
    return S


def load_or_build_S(
    track: str,
    cf: str,
    k: int,
    train: sparse.csr_matrix,
    *,
    runs_dir: Path | None = None,
    art: Path | None = None,
    fit_context: dict | None = None,
) -> sparse.csr_matrix:
    from pustak.models import get_model

    run = latest_tune_run(track, cf, runs_dir)
    path = (paths.ART if art is None else Path(art)) / "cf" / f"{track}-{cf}-k{k}.npz"
    digest = hashlib.sha256()
    digest.update(f"{run['id']}|{run['finished']}|{k}|{train.shape}".encode())
    arrays = [train.indptr, train.indices, train.data]
    if fit_context is not None:
        arrays.append(fit_context["candidates"])
        digest.update(str(fit_context["train_user_rows"]).encode("ascii"))
    for array in arrays:
        digest.update(array.dtype.str.encode("ascii"))
        digest.update(memoryview(np.ascontiguousarray(array)).cast("B"))
    key = digest.hexdigest().encode("ascii")
    if path.exists():
        with path.open("rb") as stream:
            with ZipFile(stream) as archive:
                cached = archive.comment == key
            if cached:
                stream.seek(0)
                return sparse.csr_matrix(sparse.load_npz(stream), dtype=np.float32)
    model = get_model(cf)()
    model.fit(train, **(run["metrics"]["best_params"] | (fit_context or {})))
    matrix = S_from(model, k)
    save_S(path, matrix, cache_key=key)
    return matrix
