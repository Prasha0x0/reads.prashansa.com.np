from __future__ import annotations

import numpy as np
from scipy import sparse

from pustak.cf import NeighbourModel, neighbour_blocks
from pustak.models.base import binarize, register


def _row_normalize(x: sparse.csr_matrix) -> sparse.csr_matrix:
    mass = np.asarray(x.sum(axis=1)).ravel()
    scale = np.divide(1.0, mass, out=np.zeros_like(mass), where=mass > 0)
    return x.multiply(scale[:, None]).tocsr()


@register("rp3beta")
class RP3beta(NeighbourModel):
    name = "rp3beta"

    def fit(
        self,
        train: sparse.csr_matrix,
        *,
        alpha: float = 1.0,
        beta: float = 0.6,
        k: int = 100,
        min_weight: float = 3,
        neg_weight: float = 0.0,
        **_: object,
    ) -> None:
        self.set_feedback(min_weight, neg_weight)
        x = binarize(train, min_weight).astype(np.float32, copy=False)
        items = x.T.tocsr()
        p_ui = _row_normalize(x)
        p_iu = _row_normalize(items)
        np.power(p_ui.data, alpha, out=p_ui.data)
        np.power(p_iu.data, alpha, out=p_iu.data)
        popularity = np.diff(items.indptr).astype(np.float32)
        penalty = np.power(popularity, -beta, out=np.zeros_like(popularity), where=popularity > 0)

        def walk(start: int, stop: int) -> sparse.csr_matrix:
            block = p_iu[start:stop] @ p_ui
            block.data *= penalty[block.indices]
            return block

        self.similarity = _row_normalize(neighbour_blocks(items.shape[0], k, walk))
