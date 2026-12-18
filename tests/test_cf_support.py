from __future__ import annotations

import numpy as np
from scipy import sparse

from pustak.cf import co_readers, with_min_support


def test_links_need_enough_shared_readers() -> None:
    # Readers 0 to 2 read books 0 and 1; reader 3 reads books 1 and 2 only.
    train = sparse.csr_matrix(np.array([
        [1, 1, 0],
        [1, 1, 0],
        [1, 1, 0],
        [0, 1, 1],
    ], dtype=np.float32))
    S = sparse.csr_matrix(np.array([
        [0, 0.5, 0.0],
        [0.4, 0, 0.9],
        [0, 1.0, 0],
    ], dtype=np.float32))
    assert co_readers(S, train).tolist() == [3, 3, 1, 1]
    kept = with_min_support(S, train, 2)
    np.testing.assert_allclose(kept.toarray(), [[0, 0.5, 0], [0.4, 0, 0], [0, 0, 0]])
    assert with_min_support(S, train, 1) is S
