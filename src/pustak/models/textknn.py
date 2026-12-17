"""Rank catalogue items by cosine similarity to a signed reading profile."""

from __future__ import annotations

import numpy as np
from scipy.sparse import csr_matrix

from pustak import paths
from pustak.models.base import BaseRecommender, register


def _normalize_rows(matrix: np.ndarray) -> np.ndarray:
    lengths = np.linalg.norm(matrix, axis=1, keepdims=True)
    return np.divide(matrix, lengths, out=np.zeros_like(matrix), where=lengths > 0)


def _item_vectors(vecs: np.ndarray) -> np.ndarray:
    matrix = np.asarray(vecs, dtype=np.float32)
    if matrix.ndim != 2 or matrix.shape[1] == 0:
        raise ValueError("Item vectors must have shape (n_items, dimension) with dimension > 0")
    if not np.isfinite(matrix).all():
        raise ValueError("Item vectors must be finite")
    return _normalize_rows(matrix)


class TextKNN(BaseRecommender):
    name = "textknn-base"

    def __init__(self, vecs: np.ndarray | None = None) -> None:
        self._initial_vectors = None if vecs is None else _item_vectors(vecs)
        self.vecs = self._initial_vectors
        self.neg_weight = 0.5
        self.to_read_weight = 0.3

    def fit(
        self,
        train: csr_matrix,
        vecs_path: str | None = None,
        vecs: np.ndarray | None = None,
        neg_weight: float = 0.5,
        *,
        track: str = "open",
        to_read_weight: float = 0.3,
        **_: object,
    ) -> None:
        if not all(np.isfinite(w) and w >= 0 for w in (neg_weight, to_read_weight)):
            raise ValueError("Profile weights must be finite and nonnegative")
        if vecs is not None and vecs_path is not None:
            raise ValueError("Specify one vector source")
        if vecs is not None:
            vectors = _item_vectors(vecs)
        elif vecs_path is None and self._initial_vectors is not None:
            vectors = self._initial_vectors
        else:
            variant = self.name.removeprefix("textknn-")
            path = vecs_path or paths.ART / "vectors" / f"{track}-{variant}.npy"
            vectors = _item_vectors(np.load(path, allow_pickle=False))
        if vectors.shape[0] != train.shape[1]:
            raise ValueError("The vector file must have one row per training matrix column")
        self.vecs = vectors
        self.neg_weight = neg_weight
        self.to_read_weight = to_read_weight

    def scores(self, foldin: csr_matrix) -> np.ndarray:
        if self.vecs is None:
            raise RuntimeError("Fit TextKNN with item vectors before scoring")
        if foldin.shape[1] != self.vecs.shape[0]:
            raise ValueError("Fold-in columns must match the item vectors")
        weights = foldin.astype(np.float32, copy=True)
        values = weights.data
        weights.data = np.select(
            [values >= 3, values == 2, (values == 1) | (values < 0)],
            [1.0, self.to_read_weight, -self.neg_weight],
            default=0.0,
        ).astype(np.float32)
        # Dividing the sum by total absolute weight leaves its unit direction unchanged.
        profiles = _normalize_rows(weights @ self.vecs)
        return profiles @ self.vecs.T


@register("textknn-base")
class TextKNNBase(TextKNN):
    name = "textknn-base"


@register("textknn-finetuned")
class TextKNNFinetuned(TextKNN):
    name = "textknn-finetuned"
