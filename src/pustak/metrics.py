from __future__ import annotations

from collections.abc import Iterable
from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    from scipy.sparse import csr_matrix


def _unique_picks(row: np.ndarray) -> np.ndarray:
    _, first = np.unique(row, return_index=True)
    return row[np.sort(first)]


def _hits(ranked: np.ndarray, relevant: np.ndarray, k: int) -> tuple[np.ndarray, int]:
    if k < 0:
        raise ValueError("k must be nonnegative")
    target = np.unique(list(relevant))
    return np.isin(_unique_picks(np.asarray(ranked))[:k], target), min(k, target.size)


def recall_at_k(ranked: np.ndarray, relevant: np.ndarray, k: int) -> float:
    hits, ideal = _hits(ranked, relevant, k)
    return float(hits.sum() / ideal) if ideal else 0.0


def ndcg_at_k(ranked: np.ndarray, relevant: np.ndarray, k: int) -> float:
    hits, ideal = _hits(ranked, relevant, k)
    if not ideal:
        return 0.0
    discount = 1 / np.log2(np.arange(k) + 2)
    return float((hits @ discount[:hits.size]) / discount[:ideal].sum())


def batch_recall_ndcg(
    topk: np.ndarray, holdout: csr_matrix, ks: Iterable[int]
) -> dict[str, np.ndarray]:
    """Score corresponding ranking and holdout rows. A missing pick has id -1."""
    ranked = np.asarray(topk)
    if ranked.ndim != 2 or ranked.shape[0] != holdout.shape[0]:
        raise ValueError("rankings and holdout must have the same number of rows")
    ks = tuple(ks)
    if not ks or min(ks) < 1:
        raise ValueError("ks must contain positive cutoffs")
    if not holdout.has_canonical_format or np.any(holdout.data == 0):
        holdout = holdout.copy()
        holdout.sum_duplicates()
        holdout.eliminate_zeros()
    n_rel = np.diff(holdout.indptr)
    picks = np.full(ranked.shape, -1, dtype=np.intp)
    for i, row in enumerate(ranked):
        unique = _unique_picks(row)
        picks[i, :unique.size] = unique
    hits = np.zeros(picks.shape, dtype=bool)
    rows, slots = np.nonzero(picks >= 0)
    if rows.size:
        values = holdout[rows, picks[rows, slots]]
        hits[rows, slots] = np.asarray(values).ravel() > 0
    discount = 1 / np.log2(np.arange(max(ks)) + 2)
    ideal_dcg = np.r_[0.0, discount.cumsum()]
    result = {}
    for k in ks:
        ideal = np.minimum(k, n_rel)
        prefix = hits[:, :k]
        dcg = prefix @ discount[:prefix.shape[1]]
        result[f"recall@{k}"] = (prefix.sum(axis=1) / np.maximum(ideal, 1)).astype(np.float32)
        result[f"ndcg@{k}"] = (dcg / np.maximum(ideal_dcg[ideal], 1)).astype(np.float32)
    return result


def _items(topk: np.ndarray) -> np.ndarray:
    ranked = np.asarray(topk)
    return ranked[ranked >= 0]


def coverage(topk: np.ndarray, n_items: int) -> float:
    return float(np.unique(_items(topk)).size / n_items) if n_items else 0.0


def gini(topk: np.ndarray, n_items: int) -> float:
    counts = np.sort(np.bincount(_items(topk), minlength=n_items)).astype(np.float64)
    total = counts.sum()
    if not total:
        return 0.0
    weights = 2 * np.arange(n_items, dtype=np.float64) + 1 - n_items
    return float((weights @ counts) / (n_items * total))


def avg_popularity(topk: np.ndarray, pop: np.ndarray) -> float:
    items = _items(topk)
    return float(np.mean(np.asarray(pop)[items])) if items.size else 0.0


def long_tail_share(topk: np.ndarray, pop: np.ndarray, head_frac: float = 0.2) -> float:
    if not 0 <= head_frac <= 1:
        raise ValueError("head_frac must be between zero and one")
    items = _items(topk)
    if not items.size:
        return 0.0
    popularity = np.asarray(pop, dtype=np.float64)
    order = np.argsort(-popularity, kind="stable")
    head = np.zeros(order.size, dtype=bool)
    head[order[:int(np.ceil(head_frac * order.size))]] = True
    return float(np.mean(~head[items]))


def novelty(topk: np.ndarray, pop: np.ndarray, *, n_users: int | None = None) -> float:
    """Supply the population that produced pop when it differs from the ranking rows."""
    items = _items(topk)
    if not items.size:
        return 0.0
    population = len(topk) if n_users is None else n_users
    if population < 1:
        raise ValueError("novelty requires a positive population size")
    frequency = np.maximum(np.asarray(pop)[items], 1)
    return float(np.mean(-np.log2(frequency / population)))


def ild(topk: np.ndarray, vecs: np.ndarray) -> float:
    """Average the cosine distance of distinct pairs within each recommendation list."""
    total = 0.0
    for row in topk:
        items = row[row >= 0]
        count = items.size
        if count < 2:
            continue
        vectors = np.asarray(vecs[items], dtype=np.float64)
        norms = np.linalg.norm(vectors, axis=1, keepdims=True)
        vectors /= np.where(norms > 0, norms, 1.0)
        summed = vectors.sum(axis=0)
        off_diag = summed @ summed - np.einsum("ij,ij->", vectors, vectors)
        cosine = np.clip(off_diag / (count * (count - 1)), -1.0, 1.0)
        total += 1.0 - cosine
    return float(total / len(topk)) if len(topk) else 0.0


def bootstrap_diff(
    a: np.ndarray, b: np.ndarray, n: int = 10_000, seed: int = 0
) -> tuple[float, float, float]:
    a, b = np.asarray(a, dtype=np.float64), np.asarray(b, dtype=np.float64)
    if a.ndim != 1 or a.shape != b.shape or not a.size or n < 1:
        raise ValueError("paired bootstrap requires matching nonempty vectors and n >= 1")
    diff = a - b
    mean = float(diff.mean())
    if np.all(diff == diff[0]):
        return mean, float(diff[0]), float(diff[0])
    rng = np.random.default_rng(seed)
    estimates = np.empty(n)
    chunk = max(1, 1_000_000 // diff.size)
    for start in range(0, n, chunk):
        stop = min(n, start + chunk)
        sample = rng.integers(diff.size, size=(stop - start, diff.size))
        estimates[start:stop] = diff[sample].mean(axis=1)
    lo, hi = np.quantile(estimates, (0.025, 0.975))
    return mean, float(lo), float(hi)


def holm(pvals: list[float]) -> list[float]:
    p = np.asarray(pvals, dtype=np.float64)
    if not np.all((p >= 0) & (p <= 1)):
        raise ValueError("p-values must be between zero and one")
    order = np.argsort(p, kind="stable")
    adjusted = np.empty_like(p)
    scaled = p[order] * np.arange(p.size, 0, -1)
    adjusted[order] = np.minimum(1.0, np.maximum.accumulate(scaled))
    return adjusted.tolist()
