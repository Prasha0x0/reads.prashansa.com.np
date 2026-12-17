from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pytest
from scipy.sparse import csr_matrix

from pustak.bandit import Greedy, LinTS, NoUpdate, _offset, _play, fit_pca, simulate


@pytest.mark.parametrize("policy_type", [Greedy, LinTS])
@pytest.mark.parametrize("reward", [1.0, -1.0])
def test_update_moves_mean_towards_reward(policy_type: type[LinTS], reward: float) -> None:
    policy = policy_type(d=2, prior_prec=2.0, noise=0.5, seed=7)
    np.testing.assert_array_equal(policy.mean, np.zeros(2))
    x = np.array([1.0, 0.5])
    policy.update(x, reward)
    expected_a = 2 * np.eye(2) + 4 * np.outer(x, x)
    expected_b = 4 * reward * x
    np.testing.assert_allclose(policy.A, expected_a)
    np.testing.assert_allclose(policy.b, expected_b)
    np.testing.assert_allclose(policy.mean, np.linalg.solve(expected_a, expected_b))
    assert 0 < reward * (policy.mean @ x) < 1
    policy.reset(np.zeros(2))
    np.testing.assert_array_equal(policy.mean, np.zeros(2))


def test_offset_preserves_initial_ranking_and_stays_fixed() -> None:
    # Identical features cannot encode the score gaps or distinguish the two leaders.
    x = np.ones((4, 1))
    scores = np.array([12, 4, 12, -3])
    offset = _offset(scores)
    np.testing.assert_allclose(offset, (scores - scores.mean()) / scores.std())
    np.testing.assert_array_equal(_offset(np.ones(3)), np.zeros(3))
    none = NoUpdate(d=1)
    greedy = Greedy(d=1)
    np.testing.assert_array_equal(offset + greedy.sample_scores(x), offset + none.sample_scores(x))
    draw = LinTS(d=1, seed=8).sample_scores(x)
    np.testing.assert_allclose(np.diff(offset + draw), np.diff(offset))
    assert draw[0] != 0
    relevant = np.array([False, False, True, False])
    for policy in (none, greedy):
        counts = _play(policy, x, offset, relevant, (1, 2))
        assert counts["hits@1"] == 0 and counts["hits@2"] == 1
    # The miss and hit supplied equal and opposite feedback on the same feature.
    np.testing.assert_array_equal(greedy.b, [0.0])
    np.testing.assert_array_equal(greedy.A, [[3.0]])


def _world() -> tuple[SimpleNamespace, np.ndarray, np.ndarray]:
    readers, items = 24, 32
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
    offset = _offset(np.array([8, 5, 2]))
    for reward in (-1, 1):
        policy.update(x[1], reward)
        np.testing.assert_array_equal(offset + policy.sample_scores(x), offset)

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
