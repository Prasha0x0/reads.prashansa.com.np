from __future__ import annotations

import numpy as np
from scipy import sparse

from pustak.cf import FeedbackModel
from pustak.models.base import binarize, register


@register("ials")
class IALS(FeedbackModel):
    name = "ials"

    def fit(
        self,
        train: sparse.csr_matrix,
        *,
        factors: int = 128,
        regularization: float = 0.01,
        alpha: float = 1.0,
        iterations: int = 15,
        min_weight: float = 3,
        neg_weight: float = 0.0,
        seed: int = 0,
        **_: object,
    ) -> None:
        from implicit.als import AlternatingLeastSquares
        from implicit.gpu import HAS_CUDA

        self.set_feedback(min_weight, neg_weight)
        if alpha <= 0 or regularization <= 0:
            raise ValueError("alpha and regularization must be positive")
        als = AlternatingLeastSquares(
            factors=factors,
            regularization=regularization,
            alpha=alpha,
            iterations=iterations,
            random_state=seed,
            use_gpu=HAS_CUDA,
        )
        als.fit(binarize(train, min_weight), show_progress=False)
        y = als.item_factors
        self.item_factors = np.asarray(y.to_numpy() if HAS_CUDA else y, dtype=np.float32)
        y64 = self.item_factors.astype(np.float64)
        self.yty = y64.T @ y64
        self.yty.flat[:: self.yty.shape[0] + 1] += regularization
        self.alpha = alpha

    def scores(self, foldin: sparse.csr_matrix) -> np.ndarray:
        x = self.feedback(foldin)
        y = self.item_factors
        if x.shape[1] != y.shape[0]:
            raise ValueError("fold-in width differs from training width")
        factors = y.shape[1]
        users = np.zeros((x.shape[0], factors), dtype=np.float32)
        active = np.flatnonzero(np.diff(x.indptr))
        batch = max(1, min(128, 2_000_000 // (factors * factors)))
        for start in range(0, active.size, batch):
            rows = active[start:start + batch]
            systems = np.empty((rows.size, factors, factors), dtype=np.float64)
            targets = np.empty((rows.size, factors), dtype=np.float64)
            for i, row in enumerate(rows):
                lo, hi = x.indptr[row:row + 2]
                seen = y[x.indices[lo:hi]].astype(np.float64)
                signed = self.alpha * x.data[lo:hi].astype(np.float64)
                delta = np.abs(signed) - 1.0
                systems[i] = self.yty + seen.T @ (delta[:, None] * seen)
                targets[i] = seen.T @ signed
            users[rows] = np.linalg.solve(systems, targets[:, :, None])[:, :, 0]
        return users @ y.T
