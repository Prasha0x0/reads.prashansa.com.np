from __future__ import annotations

from unittest.mock import Mock

import numpy as np
import pytest
from scipy.sparse import csr_matrix

from pustak.metrics import batch_recall_ndcg, ndcg_at_k, recall_at_k
from pustak.models import get_model


def test_ranked_duplicates_removed_before_cutoff() -> None:
    ranked = np.array([3, 3, 0, 1])
    relevant = np.array([3, 1])
    holdout = csr_matrix([[0, 1, 0, 1]])
    batch = batch_recall_ndcg(ranked[None, :], holdout, (2, 3))
    for k, expected_recall, dcg in [(2, 0.5, 1), (3, 1, 1.5)]:
        expected_ndcg = dcg / (1 + 1 / np.log2(3))
        assert recall_at_k(ranked, relevant, k) == expected_recall
        assert ndcg_at_k(ranked, relevant, k) == pytest.approx(expected_ndcg)
        assert batch[f"recall@{k}"][0] == expected_recall
        assert batch[f"ndcg@{k}"][0] == pytest.approx(expected_ndcg)


def test_rp3beta_sums_powered_paths() -> None:
    train = csr_matrix([[4, 4, 0], [4, 4, 4]], dtype=np.float32)
    model = get_model("rp3beta")()
    model.fit(train, alpha=0.5, beta=0, extra_option=123)
    first = np.sqrt(1 / 4) + np.sqrt(1 / 6)
    second = np.sqrt(1 / 6)
    np.testing.assert_allclose(
        model.similarity.toarray()[0], np.array([0, first, second]) / (first + second),
        atol=1e-6,
    )


@pytest.mark.parametrize("setting,skipped", [(None, True), ("0", True), ("1", False)])
def test_slow_mark_opt_in(monkeypatch: pytest.MonkeyPatch, setting: str | None, skipped: bool):
    from conftest import pytest_collection_modifyitems

    if setting is None:
        monkeypatch.delenv("PUSTAK_SLOW", raising=False)
    else:
        monkeypatch.setenv("PUSTAK_SLOW", setting)
    slow, fast = Mock(), Mock()
    slow.get_closest_marker.return_value = pytest.mark.slow
    fast.get_closest_marker.return_value = None
    pytest_collection_modifyitems([slow, fast])
    assert slow.add_marker.called == skipped
    if skipped:
        assert slow.add_marker.call_args.args[0].name == "skip"
    fast.add_marker.assert_not_called()
