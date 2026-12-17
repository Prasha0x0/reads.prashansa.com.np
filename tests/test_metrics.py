from __future__ import annotations

import numpy as np
import pytest
from scipy.sparse import csr_matrix

from pustak.metrics import (
    avg_popularity,
    batch_recall_ndcg,
    bootstrap_diff,
    coverage,
    gini,
    holm,
    ild,
    long_tail_share,
    ndcg_at_k,
    novelty,
    recall_at_k,
)


@pytest.mark.parametrize("target,recall,ndcg", [(1, 1, 1 / np.log2(3)), (5, 0, 0)])
def test_single_target(target: int, recall: float, ndcg: float) -> None:
    ranked = np.array([3, 1, 2])
    relevant = np.array([target])
    assert recall_at_k(ranked, relevant, 2) == recall
    assert ndcg_at_k(ranked, relevant, 2) == pytest.approx(ndcg)


def test_batch_cutoffs() -> None:
    picks = np.array([[1, 0, 2], [2, -1, -1], [1, 2, 0]], np.int32)
    holdout = csr_matrix([[1, 1, 1], [0, 0, 1], [0, 0, 0]])
    values = batch_recall_ndcg(picks, holdout, (1, 2, 3))
    for row, ranked in enumerate(picks):
        relevant = holdout.getrow(row).indices
        for k in (1, 2, 3):
            assert values[f"recall@{k}"][row] == pytest.approx(recall_at_k(ranked, relevant, k))
            assert values[f"ndcg@{k}"][row] == pytest.approx(ndcg_at_k(ranked, relevant, k))


def test_catalogue_distribution() -> None:
    picks = np.array([[0, 1], [1, 2]], dtype=np.int32)
    assert coverage(picks, 4) == 0.75
    assert gini(picks, 4) == pytest.approx(0.375)
    assert gini(np.array([[0, 1, 2, 3]]), 4) == 0


def test_popularity_metrics() -> None:
    pop = np.array([2, 2, 1, 0, 0])
    picks = np.array([[0, 1], [3, -1]])
    assert avg_popularity(picks, pop) == pytest.approx(4 / 3)
    assert long_tail_share(picks, pop) == pytest.approx(2 / 3)
    assert novelty(picks, pop) == pytest.approx(1 / 3)
    assert novelty(picks, pop, n_users=4) == pytest.approx(4 / 3)


def test_ild_averages_lists() -> None:
    vectors = np.array([[2, 0], [0, 3], [-2, 0]])
    picks = np.array([[0, 1, 2], [2, -1, -1]])
    assert ild(picks, vectors) == pytest.approx((1 + 2 + 1) / 3 / 2)


def test_bootstrap_identical() -> None:
    a = np.array([0.2, 0.8, 0.3, 0.5])
    assert bootstrap_diff(a, a) == (0, 0, 0)


def test_bootstrap_known_shift() -> None:
    a = np.array([0.2, 0.8, 0.3, 0.5])
    assert bootstrap_diff(a + 0.1, a) == pytest.approx((0.1, 0.1, 0.1))


def test_bootstrap_matches_seeded_paired_draws() -> None:
    a = np.array([0.25, 0.75, 0.0])
    b = np.array([0.5, 0.25, 0.0])
    draws = np.random.default_rng(9).integers(3, size=(91, 3))
    resampled = (a[draws] - b[draws]).mean(axis=1)
    expected = ((a - b).mean(), *np.quantile(resampled, [0.025, 0.975]))
    assert bootstrap_diff(a, b, n=91, seed=9) == pytest.approx(expected)


def test_holm() -> None:
    assert holm([0.01, 0.04, 0.03]) == pytest.approx([0.03, 0.06, 0.06])
