from __future__ import annotations

import numpy as np
import pytest
from scipy.sparse import csr_matrix

from pustak import cf, paths
from pustak.fusion import profile_from_row
from pustak.models import get_model


@pytest.mark.parametrize("minimum", [2, 3, 4])
def test_binary_threshold_keeps_seen_ids(minimum: int) -> None:
    row = csr_matrix([[0, -1, 1, 2, 3, 4, 5]])
    profile = profile_from_row(row, mode="binary", min_weight=minimum)
    np.testing.assert_array_equal(profile.items, [1, 2, 3, 4, 5, 6])
    np.testing.assert_array_equal(profile.weights, row.data >= minimum)


def test_cf_only_binary_hybrid_matches_rp3beta_top50(tmp_path, monkeypatch) -> None:
    n, k = 88, 22
    ids = np.arange(n, dtype=np.int32)
    rng = np.random.default_rng(31)
    baseline = get_model("rp3beta")()
    baseline.set_feedback(min_weight=2, neg_weight=0)
    # Supply fixed outgoing rows to isolate fold-in and ranking from model training.
    similarities = rng.permutation(n * n).reshape(n, n).astype(np.float32)
    np.fill_diagonal(similarities, 0)
    baseline.similarity = cf.topk_rows(similarities, k)

    def build(track, name, cutoff, train, *, fit_context):
        assert (track, name, cutoff) == ("open", "rp3beta", k)
        return cf.S_from(baseline, cutoff)

    monkeypatch.setattr(cf, "load_or_build_S", build)
    monkeypatch.setattr(paths, "ART", tmp_path)
    (tmp_path / "vectors").mkdir()
    np.save(tmp_path / "vectors" / "open-base.npy", rng.normal(size=(n, 4)).astype(np.float32))
    history = np.zeros((1, n), dtype=np.float32)
    history[0, :10] = [-1, 1, 2, 3, 4, 5, 3, 4, 2, 5]
    rows = csr_matrix(history)
    hybrid = get_model("pustak-hybrid")()
    hybrid.fit(
        rows, track="open", cf="rp3beta", vectors="base", weights="binary",
        min_weight=2, k_neigh=k, w_cf=1, w_pop=0, w_txt=0, dim=4,
        candidates=ids, logpop=ids.astype(np.float32),
    )
    expected = baseline.topk(rows, 50, ids)
    np.testing.assert_array_equal(hybrid.topk(rows, 50, ids), expected)
    assert np.isneginf(hybrid.scores(rows)[0, :10]).all()
