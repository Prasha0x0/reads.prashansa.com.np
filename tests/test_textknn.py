from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
from scipy.sparse import csr_matrix

from pustak import paths
from pustak.models import get_model
from pustak.models.textknn import TextKNN


def test_textknn_negative_subtracts() -> None:
    vectors = np.array([[2, 0], [0, 3], [1, 0], [0, 1]], dtype=np.float32)
    model = TextKNN()
    model.fit(csr_matrix((0, 4)), vecs=vectors, neg_weight=0.5)
    foldin = csr_matrix([[4, 1, 0, 0], [4, -1, 0, 0], [4, 2, 0, 0], [0, -1, 0, 0]])
    scored = model.scores(foldin)[:, 2:]
    expected = np.array([[1, -0.5], [1, -0.5], [1, 0.3], [0, -1]])
    expected /= np.linalg.norm(expected, axis=1, keepdims=True)
    np.testing.assert_allclose(scored, expected, atol=1e-6)
    np.testing.assert_array_equal(foldin.data, [4, 1, 4, -1, 4, 2, -1])


def test_textknn_scores_shape() -> None:
    vectors = np.eye(4, dtype=np.float32)
    model = TextKNN(vectors)
    scores = model.scores(csr_matrix([[0, 0, 0, 0], [0, 0, 3, 0]]))
    assert scores.shape == (2, 4)
    assert scores.dtype == np.float32
    np.testing.assert_array_equal(scores, [[0, 0, 0, 0], [0, 0, 1, 0]])
    assert model.scores(csr_matrix((0, 4))).shape == (0, 4)


@pytest.mark.parametrize("variant", ["base", "finetuned"])
def test_textknn_loads_track_vectors(
    variant: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(paths, "ART", tmp_path)
    directory = tmp_path / "vectors"
    directory.mkdir()
    np.save(directory / f"goodreads-{variant}.npy", np.eye(3))
    model_type = get_model(f"textknn-{variant}")
    assert issubclass(model_type, TextKNN)
    model = model_type()
    model.fit(csr_matrix((1, 3)), track="goodreads", to_read_weight=0, extra_option=True)
    scores = model.scores(csr_matrix([[2, 4, 0]]))
    np.testing.assert_array_equal(scores, [[0, 1, 0]])
