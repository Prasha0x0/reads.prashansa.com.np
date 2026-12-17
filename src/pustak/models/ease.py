from __future__ import annotations

import numpy as np
from scipy import sparse

from pustak.cf import FeedbackModel
from pustak.models.base import binarize, register


class TooLarge(ValueError):
    """The candidate set exceeds the dense EASE limit."""


@register("ease")
class EASE(FeedbackModel):
    name = "ease"

    def fit(
        self,
        train: sparse.csr_matrix,
        lam: float = 100.0,
        *,
        candidates: np.ndarray | None = None,
        max_items: int = 30_000,
        min_weight: float = 3,
        neg_weight: float = 0.0,
        **_: object,
    ) -> None:
        self.set_feedback(min_weight, neg_weight)
        if lam <= 0:
            raise ValueError("lam must be positive")
        self.n_items = train.shape[1]
        if candidates is None:
            ids = np.flatnonzero(train.getnnz(axis=0))
        else:
            ids = np.asarray(candidates)
            if ids.ndim != 1 or (ids.size and ids.dtype.kind not in "iu"):
                raise ValueError("candidates must be a vector of item ids")
            ids = np.unique(ids).astype(np.intp)
        if ids.size and (ids[0] < 0 or ids[-1] >= self.n_items):
            raise ValueError("candidate id outside the catalogue")
        if ids.size > max_items:
            raise TooLarge(f"EASE has {ids.size} candidate items, limit {max_items}")
        self.candidates = ids
        if not ids.size:
            self.B = np.empty((0, 0), dtype=np.float32)
            return

        x = binarize(train[:, ids], min_weight).astype(np.float64, copy=False)
        items = x.T.tocsr()
        gram = np.empty((ids.size, ids.size), dtype=np.float64)
        for start in range(0, ids.size, 128):
            stop = min(start + 128, ids.size)
            gram[start:stop] = (items[start:stop] @ x).toarray()
        gram.flat[:: ids.size + 1] += lam
        precision = np.linalg.inv(gram)
        del gram
        precision /= -precision.diagonal().copy()
        np.fill_diagonal(precision, 0.0)
        self.B = precision.astype(np.float32)

    def scores(self, foldin: sparse.csr_matrix) -> np.ndarray:
        if foldin.shape[1] != self.n_items:
            raise ValueError("fold-in width differs from training width")
        scores = np.zeros(foldin.shape, dtype=np.float32)
        if self.candidates.size:
            x = self.feedback(foldin[:, self.candidates])
            scores[:, self.candidates] = x @ self.B
        return scores
