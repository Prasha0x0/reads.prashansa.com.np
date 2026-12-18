from __future__ import annotations

from collections.abc import Callable
from contextlib import AbstractContextManager, nullcontext
from pathlib import Path
from typing import TYPE_CHECKING, Any, Protocol

import numpy as np
from scipy.sparse import csr_matrix

if TYPE_CHECKING:
    from pustak.splits import Split


type RowContext = Callable[[np.ndarray], AbstractContextManager]


class Recommender(Protocol):
    name: str

    def fit(self, train: csr_matrix, **hp: Any) -> None: ...

    def scores(self, foldin: csr_matrix) -> np.ndarray: ...

    def topk(
        self, foldin: csr_matrix, k: int, candidates: np.ndarray | None = None
    ) -> np.ndarray: ...


REGISTRY: dict[str, type] = {}


def register[T: type](name: str) -> Callable[[T], T]:
    def decorate(cls: T) -> T:
        REGISTRY[name] = cls
        return cls

    return decorate


def binarize(m: csr_matrix, min_weight: float) -> csr_matrix:
    """Return unit entries for observations at or above the threshold."""
    result = m.astype(np.float32, copy=True)
    result.sum_duplicates()
    result.data[:] = result.data >= min_weight
    result.eliminate_zeros()
    return result


class BaseRecommender:
    name: str

    def prepare(
        self, split: Split, part: str, split_dir: str | Path | None = None
    ) -> RowContext:
        """Return a scoring context that accepts row indices within this part."""
        return nullcontext

    def scores(self, foldin: csr_matrix) -> np.ndarray:
        raise NotImplementedError

    def topk(
        self, foldin: csr_matrix, k: int, candidates: np.ndarray | None = None
    ) -> np.ndarray:
        """Return sorted unseen picks. Pad a short row with -1."""
        if k < 0:
            raise ValueError("k must be nonnegative")
        n_rows, n_items = foldin.shape
        result = np.full((n_rows, k), -1, dtype=np.int32)
        if not k or not n_rows or not n_items:
            return result
        excluded = np.zeros(n_items, dtype=bool)
        if candidates is not None:
            excluded.fill(True)
            excluded[candidates] = False
        for offset in range(0, n_rows, 1024):
            block = foldin[offset:offset + 1024]
            scores = np.asarray(self.scores(block))
            if scores.shape != block.shape:
                raise ValueError("scores and fold-in have different shapes")
            for row in range(block.shape[0]):
                values = np.array(scores[row], dtype=np.float32, copy=True)
                values[excluded] = -np.inf
                start, stop = block.indptr[row:row + 2]
                seen = block.indices[start:stop][block.data[start:stop] != 0]
                values[seen] = -np.inf
                values[np.isnan(values)] = -np.inf
                count = min(k, np.count_nonzero(values > -np.inf))
                if not count:
                    continue
                boundary = n_items - count
                pivot = np.argpartition(values, boundary)[boundary]
                threshold = values[pivot]
                above = np.flatnonzero(values > threshold)
                tied = np.flatnonzero(values == threshold)[:count - above.size]
                picks = np.concatenate((above, tied))
                order = np.lexsort((picks, -values[picks]))
                result[offset + row, :count] = picks[order]
            del scores
        return result
