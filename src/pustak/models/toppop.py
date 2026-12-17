from __future__ import annotations

import numpy as np
from scipy.sparse import csr_matrix

from pustak.models.base import BaseRecommender, register


def positive_counts(train: csr_matrix) -> np.ndarray:
    return np.bincount(train.indices[train.data > 0], minlength=train.shape[1])


@register("toppop")
class TopPop(BaseRecommender):
    name = "toppop"

    def fit(
        self,
        train: csr_matrix,
        *,
        use_baskets: bool = True,
        train_user_rows: int | None = None,
        **_: object,
    ) -> None:
        if not use_baskets:
            if train_user_rows is None:
                raise ValueError("supply train_user_rows to exclude basket rows")
            if not 0 <= train_user_rows <= train.shape[0]:
                raise ValueError("train_user_rows is outside the training matrix")
            train = train[:train_user_rows]
        self.pop = positive_counts(train).astype(np.float32)

    def scores(self, foldin: csr_matrix) -> np.ndarray:
        return np.broadcast_to(self.pop, (foldin.shape[0], self.pop.size))
