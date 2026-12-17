from __future__ import annotations

from pathlib import Path

import numpy as np
import polars as pl
import pytest
from scipy.sparse import csr_matrix

from pustak import paths
from pustak.evaluate import cli_evaluate, evaluate, item_popularity, run_eval
from pustak.models import get_model
from pustak.models.base import BaseRecommender, binarize
from pustak.models.ease import TooLarge
from pustak.runs import load_run
from pustak.splits import Split, save_split


@pytest.fixture
def split() -> Split:
    train = csr_matrix([
        [4, 1, 0, 0, 0, 0],
        [2, 0, 5, -1, 0, 0],
        [0, 1, 1, 0, 0, 0],
    ], dtype=np.float32)
    foldin = csr_matrix([[4, -1, 0, 0, 0, 0], [0, 0, 3, 0, 0, 0], [0] * 6], dtype=np.float32)
    holdout = csr_matrix([[0, 0, 1, 0, 1, 0], [1, 0, 0, 0, 0, 0], [0] * 6], dtype=np.float32)
    return Split(
        train=train, val_foldin=foldin, val_holdout=holdout,
        test_foldin=foldin.copy(), test_holdout=holdout.copy(),
        candidates=np.arange(5, dtype=np.int32), cold_items=np.array([4], np.int32),
        train_users=np.array([1, 2], np.int32), val_users=np.array([3, 4, 5], np.int32),
        test_users=np.array([6, 7, 8], np.int32), train_user_rows=2, basket_rows=1,
        t_cut=None, order_checked=False, counts={}, track="open", seed=0, cut_quantile=0.9,
        order_check={}, times={},
    )


def test_toppop_ranking(split: Split) -> None:
    model = get_model("toppop")()
    model.fit(split.train)
    empty = csr_matrix((2, 6), dtype=np.float32)
    np.testing.assert_array_equal(item_popularity(split), [2, 2, 2, 0, 0, 0])
    np.testing.assert_array_equal(model.scores(empty), [[2, 2, 2, 0, 0, 0]] * 2)
    np.testing.assert_array_equal(model.topk(empty, 2), [[0, 1]] * 2)
    model.fit(split.train, use_baskets=False, train_user_rows=2)
    np.testing.assert_array_equal(model.scores(empty)[0], [2, 1, 1, 0, 0, 0])


def test_foldin_masked(split: Split) -> None:
    model = get_model("toppop")()
    model.fit(split.train)
    picks = model.topk(split.val_foldin[:2], 5, split.candidates)
    assert picks.dtype == np.int32
    np.testing.assert_array_equal(picks, [[2, 3, 4, -1, -1], [0, 1, 3, 4, -1]])


def test_negative_foldin_masked(split: Split) -> None:
    model = get_model("toppop")()
    model.fit(split.train)
    row = csr_matrix([[-1, 0, 0, 0, 0, 0]], dtype=np.float32)
    picks = model.topk(row, 6)
    assert 0 not in picks
    assert picks[0, 0] == 1


def test_internal_score_blocks() -> None:
    seen = np.arange(2049) % 3
    rows = csr_matrix((-np.ones(seen.size), (np.arange(seen.size), seen)), shape=(2049, 3))
    sizes = []

    class Model(BaseRecommender):
        def scores(self, foldin: csr_matrix) -> np.ndarray:
            sizes.append(foldin.shape[0])
            return np.ones(foldin.shape, dtype=np.float32)

    result = Model().topk(rows, 3)
    assert sizes == [1024, 1024, 1]
    expected = np.array([[1, 2, -1], [0, 2, -1], [0, 1, -1]])
    np.testing.assert_array_equal(result, expected[seen])


def test_binarize_preserves_weighted_input(split: Split) -> None:
    original = split.train.copy()
    binary = binarize(split.train, 3)
    assert binary.dtype == np.float32
    assert binary.nnz == 2
    np.testing.assert_array_equal(binary.toarray(), original.toarray() >= 3)
    np.testing.assert_array_equal(original.toarray(), split.train.toarray())


def test_cold_subset_drops_users_without_cold_holdout(split: Split) -> None:
    model = get_model("toppop")()
    model.fit(split.train)
    result = evaluate(model, split, "val", ks=(1, 3), subset="cold_items", batch=1)
    assert result.metrics["n_users"] == 1
    assert result.per_user.select("row", "user", "n_holdout").rows() == [(0, 3, 1)]
    assert result.metrics["recall@1"] == 0
    assert result.metrics["ndcg@3"] == pytest.approx(1 / np.log2(4))


def test_evaluate_subsample_and_batching(split: Split) -> None:
    model = get_model("toppop")()
    model.fit(split.train)
    args = dict(ks=(1, 3), users=np.array([1, 2, 0]), vecs_ref=np.eye(6))
    small = evaluate(model, split, "test", batch=1, **args)
    large = evaluate(model, split, "test", batch=10, **args)
    assert small.per_user.equals(large.per_user)
    assert small.metrics == pytest.approx(large.metrics)
    assert small.per_user.select("row", "user", "n_holdout").rows() == [(1, 7, 1), (0, 6, 2)]
    assert small.metrics["ild@3"] == pytest.approx(1)
    assert small.metrics["n_users"] == 2
    assert small.per_user["recall@1"].dtype == pl.Float32


def test_eval_writes_run_with_split_sha(
    split: Split, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    directory = tmp_path / "split-open"
    sha = save_split(split, directory, splits_json=tmp_path / "splits.json")
    monkeypatch.setattr(paths, "RUNS", tmp_path / "runs")
    monkeypatch.setattr(paths, "ART", tmp_path)
    (tmp_path / "vectors").mkdir()
    np.save(tmp_path / "vectors" / "open-base.npy", np.eye(6, dtype=np.float32))
    config = {"use_baskets": False}
    path = run_eval("toppop", "open", "test", config, split_dir=directory, seed=13, tune_run="t1")
    record = load_run(path)
    assert record["split_sha256"] == sha
    assert record["config"] == dict(config, part="test", subset="all", seed=13, tune_run="t1")
    assert record["role"] == "baseline"
    assert record["metrics"]["n_users"] == 2
    assert record["metrics"]["ild@50"] == pytest.approx(1)
    frame = pl.read_parquet(path / "per_user.parquet")
    assert frame["user"].to_list() == [6, 7]
    assert frame["ndcg@20"].mean() == pytest.approx(record["metrics"]["ndcg@20"])


def test_ease_limit_uses_judged_candidates(split: Split, tmp_path: Path) -> None:
    directory = tmp_path / "split-open"
    save_split(split, directory, splits_json=tmp_path / "splits.json")
    with pytest.raises(TooLarge, match="5 candidate items"):
        run_eval("ease", "open", "val", {"max_items": 4}, split_dir=directory)


@pytest.mark.parametrize("suffix,content", [
    (".json", '{"use_baskets": false}'), (".toml", "use_baskets = false"),
])
def test_cli_config(
    split: Split, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, suffix: str, content: str
) -> None:
    monkeypatch.setattr(paths, "PROC", tmp_path)
    monkeypatch.setattr(paths, "ART", tmp_path / "artifacts")
    monkeypatch.setattr(paths, "RUNS", tmp_path / "runs")
    save_split(split, tmp_path / "split-open", splits_json=tmp_path / "splits.json")
    path = tmp_path / f"model{suffix}"
    path.write_text(content, encoding="utf-8")
    assert cli_evaluate([
        "--model", "toppop", "--track", "open", "--part", "val", "--config", str(path),
    ]) == 0
    record = load_run(next(paths.RUNS.glob("*/run.json")))
    assert record["config"]["use_baskets"] is False
    assert record["config"]["tune_run"] is None and record["config"]["seed"] == 0
    assert "ild@50" not in record["metrics"]
