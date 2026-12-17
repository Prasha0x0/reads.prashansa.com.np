from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pytest
from scipy.sparse import csr_matrix

from pustak.bandit import Greedy, LinTS, NoUpdate, fit_pca, simulate


@pytest.mark.parametrize("policy_type", [Greedy, LinTS])
def test_update_moves_mean_towards_reward(policy_type: type[LinTS]) -> None:
    policy = policy_type(d=2, prior_prec=2.0, noise=0.5, seed=7)
    prior = np.array([0.1, -0.2])
    x = np.array([1.0, 0.5])
    policy.reset(prior)
    policy.update(x, 1.0)
    expected_a = 2 * np.eye(2) + 4 * np.outer(x, x)
    expected_b = 2 * prior + 4 * x
    np.testing.assert_allclose(policy.A, expected_a)
    np.testing.assert_allclose(policy.b, expected_b)
    np.testing.assert_allclose(policy.mean, np.linalg.solve(expected_a, expected_b))
    assert prior @ x < policy.mean @ x < 1
    policy.reset(prior)
    np.testing.assert_allclose(policy.mean, prior)


def _world() -> tuple[SimpleNamespace, np.ndarray, np.ndarray]:
    readers, items = 24, 32
    # Items in the second group have reward one. The fused ranking ties all items.
    groups = np.repeat([0, 1], items // 2)
    vectors = np.eye(2, dtype=np.float32)[groups]
    foldin = csr_matrix((readers, items), dtype=np.float32)
    holdout = csr_matrix(np.tile(groups.astype(np.float32), (readers, 1)))
    split = SimpleNamespace(
        test_foldin=foldin, test_holdout=holdout, candidates=np.arange(items, dtype=np.int32)
    )
    return split, vectors, np.zeros(items, dtype=np.float32)


def test_no_update_policy_is_static() -> None:
    policy = NoUpdate(d=2)
    x = np.array([[0.0, 1.0], [1.0, 0.0], [0.5, 0.5]])
    policy.reset(np.array([1.0, 0.0]))
    for reward in (0, 1):
        policy.update(x[1], reward)
        np.testing.assert_array_equal(np.argsort(-policy.sample_scores(x)), [0, 1, 2])

    split, vectors, scores = _world()
    # Seen items include negatives. A fused leader also lies outside the candidates.
    split.test_foldin = csr_matrix([[-1.0] + [0.0] * 31])
    split.candidates = np.array([0, 1, 3, 5, 6])
    scores[[0, 2, 6, 3, 1, 5]] = [9, 8, 7, 6, 5, 4]
    split.test_holdout = csr_matrix(([1.0, 1.0], ([0, 0], [6, 1])), shape=(1, 32))
    result = simulate(
        NoUpdate, split, "open", (1, 2, 3, 8), score_fn=lambda row: scores, vecs=vectors
    )
    assert result.select("hits@1", "hits@2", "hits@3", "hits@8").row(0) == (1, 1, 2, 2)
    assert result["hit@8"].item() == 1


def test_simulate_deterministic_with_seed() -> None:
    split, vectors, scores = _world()

    def run(seed: int):
        return simulate(
            LinTS, split, "open", users=9, seed=seed, vecs=vectors, score_fn=lambda row: scores
        )

    first = run(11)
    assert first.equals(run(11))
    assert first["row"].n_unique() == 9
    assert set(first["row"]) != set(run(12)["row"])


def test_thompson_beats_none_on_easy_problem() -> None:
    split, vectors, scores = _world()
    options = {"score_fn": lambda row: scores, "vecs": vectors, "users": 24, "seed": 19}
    static = simulate(NoUpdate, split, "open", (5, 10), **options)
    thompson = simulate(LinTS, split, "open", (5, 10), **options)
    assert static["hit@10"].mean() == 0
    assert thompson["hit@10"].mean() > static["hit@10"].mean()
    assert thompson["hits@10"].mean() > thompson["hit@10"].mean()


def test_pca_uses_centered_vectors_and_fixed_export_dimension() -> None:
    v = np.array([[8, 1], [8, 2], [8, 3]], dtype=np.float32)
    components = fit_pca(v)
    assert components.shape == (64, 2)
    assert components.dtype == np.float32
    np.testing.assert_allclose(np.abs(components[0]), [0, 1], atol=1e-6)
    np.testing.assert_array_equal(components[2:], 0)
