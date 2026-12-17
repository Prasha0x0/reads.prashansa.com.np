from __future__ import annotations

import numpy as np
import pytest
from scipy import sparse

from pustak.cf import S_from, topk_rows
from pustak.models.ease import EASE, TooLarge
from pustak.models.ials import IALS
from pustak.models.itemknn import ItemKNN
from pustak.models.rp3beta import RP3beta
from pustak.models.sansa_model import SANSA


@pytest.fixture
def train() -> sparse.csr_matrix:
    return sparse.csr_matrix([[5, 4, 0], [5, 2, 3], [0, 4, 0]], dtype=np.float32)


def test_ease_closed_form(train: sparse.csr_matrix) -> None:
    x = (train.toarray() >= 3).astype(np.float64)
    precision = np.linalg.inv(x.T @ x + 2 * np.eye(3))
    expected = np.eye(3) - precision / np.diag(precision)
    model = EASE()
    model.fit(train, lam=2)
    np.testing.assert_allclose(model.B, expected, atol=1e-6)
    np.testing.assert_array_equal(model.B.diagonal(), np.zeros(3))
    scores = model.scores(train)
    np.testing.assert_allclose(scores, x @ expected, atol=1e-6)
    assert scores.dtype == np.float32


def test_ease_too_large(train: sparse.csr_matrix) -> None:
    with pytest.raises(TooLarge):
        EASE().fit(train, max_items=2)
    wide = sparse.csr_matrix(([4], ([0], [30_005])), shape=(1, 30_006))
    model = EASE()
    model.fit(wide, max_items=1)
    assert model.B.shape == (1, 1)
    with pytest.raises(TooLarge):
        model.fit(wide, candidates=np.array([1, 30_005]), max_items=1)


def test_ease_candidate_mapping(train: sparse.csr_matrix) -> None:
    coo = train.tocoo()
    ids = np.array([1, 5, 8])
    wide = sparse.csr_matrix((coo.data, (coo.row, ids[coo.col])), shape=(3, 10))
    compact = EASE()
    compact.fit(train)
    model = EASE()
    model.fit(wide, candidates=np.array([8, 5, 4, 1]))
    expected = np.zeros(wide.shape, dtype=np.float32)
    expected[:, ids] = compact.scores(train)
    np.testing.assert_allclose(model.scores(wide), expected, atol=1e-6)
    expected_s = np.zeros((10, 10), dtype=np.float32)
    expected_s[np.ix_(ids, ids)] = S_from(compact, 1).toarray()
    np.testing.assert_allclose(S_from(model, 1).toarray(), expected_s, atol=1e-6)


def test_rp3beta_rows_normalised(train: sparse.csr_matrix) -> None:
    x = (train.toarray() >= 3).astype(np.float64)
    popularity = x.sum(axis=0)
    walk = (x.T / popularity[:, None]) @ (x / x.sum(axis=1, keepdims=True))
    expected = walk**0.7 / popularity**0.4
    np.fill_diagonal(expected, 0)
    expected /= expected.sum(axis=1, keepdims=True)

    model = RP3beta()
    model.fit(train, alpha=0.7, beta=0.4)
    weights = model.similarity.toarray()
    np.testing.assert_allclose(weights, expected, atol=1e-6)
    np.testing.assert_allclose(weights.sum(axis=1), 1, atol=1e-6)


def test_itemknn_symmetric_cosine(train: sparse.csr_matrix) -> None:
    x = (train.toarray() >= 3).astype(np.float64)
    unit = x / np.linalg.norm(x, axis=0)
    expected = unit.T @ unit
    np.fill_diagonal(expected, 0)
    model = ItemKNN()
    model.fit(train, shrink=0, k=3)
    weights = model.similarity.toarray()
    np.testing.assert_allclose(weights, expected, atol=1e-6)
    np.testing.assert_allclose(weights, weights.T, atol=1e-6)

    model.fit(train, shrink=2, k=3)
    counts = x.T @ x
    np.testing.assert_allclose(model.similarity.toarray(), expected * counts / (counts + 2))


@pytest.mark.parametrize("weighting", ["cosine", "bm25"])
def test_itemknn_topk_per_row(train: sparse.csr_matrix, weighting: str) -> None:
    model = ItemKNN()
    model.fit(train, weighting=weighting, k=1)
    assert sparse.isspmatrix_csr(model.similarity)
    np.testing.assert_array_equal(np.diff(model.similarity.indptr), [1, 1, 1])
    assert not model.similarity.diagonal().any()


def test_ials_foldin_finite(train: sparse.csr_matrix) -> None:
    pytest.importorskip("implicit")
    model = IALS()
    model.fit(train, factors=4, regularization=0.2, iterations=2, alpha=2, neg_weight=0.5)
    foldin = sparse.csr_matrix([[4, -1, 0], [0, 0, 0]], dtype=np.float32)
    scores = model.scores(foldin)
    assert scores.dtype == np.float32
    assert np.isfinite(scores).all()
    y = model.item_factors.astype(np.float64)
    confidence = np.diag([2.0, 1.0, 1.0])
    system = y.T @ confidence @ y + 0.2 * np.eye(y.shape[1])
    target = y.T @ confidence @ np.array([1.0, -1.0, 0.0])
    np.testing.assert_allclose(scores[0], y @ np.linalg.solve(system, target), atol=1e-5)
    np.testing.assert_array_equal(scores[1], np.zeros(3))


def test_sansa_wrapper(train: sparse.csr_matrix) -> None:
    pytest.importorskip("sansa")
    model = SANSA()
    model.fit(train, factorizer="cholmod", weight_matrix_density=1.0, neg_weight=0.5)
    scores = model.scores(train)
    x = np.array([[1, 1, 0], [1, -0.5, 1], [0, 1, 0]], dtype=np.float32)
    np.testing.assert_allclose(scores, x @ model.w1.toarray() @ model.w2.toarray(), atol=1e-5)
    assert scores.shape == train.shape
    assert scores.dtype == np.float32
    assert np.isfinite(scores).all()


@pytest.mark.parametrize("rating", [-1, 1, 2])
def test_negative_feedback_lowers_score(train: sparse.csr_matrix, rating: int) -> None:
    model = ItemKNN()
    model.fit(train, neg_weight=0.5)
    foldin = sparse.csr_matrix([[0, 4, 0], [0, 4, rating]], dtype=np.float32)
    scores = model.scores(foldin)
    assert scores[1, 0] < scores[0, 0]
    model.fit(train)
    scores = model.scores(foldin)
    np.testing.assert_array_equal(scores[0], scores[1])


@pytest.mark.parametrize("model_type", [EASE, ItemKNN, RP3beta])
def test_S_from_topk(train: sparse.csr_matrix, model_type: type) -> None:
    model = model_type()
    model.fit(train)
    full = model.B if isinstance(model, EASE) else model.similarity.toarray()
    weights = S_from(model, 1)
    assert sparse.isspmatrix_csr(weights)
    assert weights.shape == (3, 3)
    np.testing.assert_array_equal(np.diff(weights.indptr), [1, 1, 1])
    np.testing.assert_allclose(weights.toarray().max(axis=1), full.max(axis=1))
    assert not weights.diagonal().any()


def test_S_from_sansa_across_blocks() -> None:
    n = 260
    ids = np.arange(n)
    model = SANSA()
    model.w1 = sparse.eye(n, format="csr", dtype=np.float32)
    ring = sparse.csr_matrix((np.ones(n), (ids, (ids + 1) % n)), shape=(n, n))
    model.w2 = model.w1 * 3 + ring
    np.testing.assert_array_equal(S_from(model, 1).toarray(), ring.toarray())


def test_topk_ties_and_negative_weights() -> None:
    values = np.array([[2, 3, 2, 0], [-3, 0, -1, -2]], dtype=np.float32)
    expected = [[2, 3, 0, 0], [0, 0, -1, -2]]
    for matrix in (values, sparse.csr_matrix(values)):
        np.testing.assert_array_equal(topk_rows(matrix, 2).toarray(), expected)
        assert topk_rows(matrix, 0).shape == values.shape
        assert topk_rows(matrix, 0).nnz == 0
