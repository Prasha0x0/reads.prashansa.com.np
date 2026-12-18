from __future__ import annotations

import numpy as np
from scipy.sparse import csr_matrix

from pustak.fusion import FusionWeights, fused_scores_batch, ranked_ids


def test_top_twenty_mean_log_popularity_falls_with_gems() -> None:
    # The reader likes book zero. Its neighbours include both classics and lesser-known books.
    n = 301
    ids = np.arange(n, dtype=np.int32)
    supported = ids[1:221]
    signal = 1.0 + (supported % 13) / 10 + 0.025 * supported
    neighbours = csr_matrix((signal, (np.zeros_like(supported), supported)), shape=(n, n))
    profile = csr_matrix(([5], ([0], [0])), shape=(1, n))
    logpop = np.log1p(np.minimum(ids, 220) ** 2).astype(np.float32)
    logpop[221:] = 0
    vectors = np.ones((n, 1), dtype=np.int8)
    scales = np.ones(n, dtype=np.float32)
    weights = FusionWeights(w_cf=1, w_txt=0, w_pop=0.05, k_neigh=220, dim=1, w_gems=0.25)

    means = []
    for gems in np.linspace(0, 1, 9):
        scores = fused_scores_batch(profile, neighbours, vectors, scales, logpop, weights, gems)[0]
        top = ranked_ids(ids, scores, 20)
        assert top.size == 20
        assert np.isin(top, supported).all()
        means.append(logpop[top].mean(dtype=np.float64))

    assert np.all(np.diff(means) <= 0)
    assert means[-1] < means[0]
