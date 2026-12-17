from __future__ import annotations

import numpy as np
from scipy import sparse

from pustak.cf import NeighbourModel, neighbour_blocks
from pustak.models.base import binarize, register


def _bm25(items: sparse.csr_matrix) -> sparse.csr_matrix:
    """Treat each item as a document and each reader as a term."""
    lengths = np.diff(items.indptr)
    if items.nnz == 0:
        return items.copy()
    frequency = np.bincount(items.indices, minlength=items.shape[1])
    idf = np.log1p((items.shape[0] - frequency + 0.5) / (frequency + 0.5))
    length_factor = 2.2 / (1.0 + 1.2 * (0.25 + 0.75 * lengths / lengths.mean()))
    weighted = items.copy()
    weighted.data *= idf[items.indices]
    weighted.data *= np.repeat(length_factor.astype(np.float32), lengths)
    return weighted


@register("itemknn")
class ItemKNN(NeighbourModel):
    name = "itemknn"

    def fit(
        self,
        train: sparse.csr_matrix,
        *,
        weighting: str = "cosine",
        k: int = 100,
        shrink: float = 0.0,
        min_weight: float = 3,
        neg_weight: float = 0.0,
        **_: object,
    ) -> None:
        self.set_feedback(min_weight, neg_weight)
        if weighting not in {"cosine", "bm25"}:
            raise ValueError("weighting must be cosine or bm25")
        if shrink < 0:
            raise ValueError("shrink must be nonnegative")

        users = binarize(train, min_weight).astype(np.float32, copy=False)
        items = users.T.tocsr()
        weighted = _bm25(items) if weighting == "bm25" else items
        norms = np.sqrt(np.asarray(weighted.multiply(weighted).sum(axis=1)).ravel())
        scale = np.divide(1.0, norms, out=np.zeros_like(norms), where=norms > 0)
        unit = weighted.multiply(scale[:, None]).tocsr()
        unit_t = unit.T.tocsr()

        def cosine(start: int, stop: int) -> sparse.csr_matrix:
            block = unit[start:stop] @ unit_t
            if shrink:
                counts = items[start:stop] @ users
                counts.data /= counts.data + shrink
                block = block.multiply(counts).tocsr()
            return block

        self.similarity = neighbour_blocks(items.shape[0], k, cosine)
