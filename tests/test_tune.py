from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import polars as pl
import pytest
from scipy import sparse

from pustak import paths, tune
from pustak.models import get_model
from pustak.runs import iter_runs
from pustak.splits import split_sha256


class GuardedSplit(SimpleNamespace):
    @property
    def test_foldin(self) -> sparse.csr_matrix:
        raise AssertionError("Tuning opened test_foldin")

    @property
    def test_holdout(self) -> sparse.csr_matrix:
        raise AssertionError("Tuning opened test_holdout")


@pytest.fixture
def split() -> GuardedSplit:
    train = sparse.eye(14, 64, dtype=np.float32, format="csr")
    return GuardedSplit(
        train=train,
        train_user_rows=10,
        n_items=64,
        sha256="c" * 64,
        candidates=np.arange(64, dtype=np.int32),
        cold_items=np.array([63], dtype=np.int32),
        val_users=np.arange(101, 108, dtype=np.int32),
        val_foldin=train[:7],
        val_holdout=train[7:14],
    )


@pytest.fixture
def tuning_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(paths, "RUNS", tmp_path / "runs")
    monkeypatch.setattr(paths, "PROC", tmp_path / "proc")
    monkeypatch.setattr(paths, "CONFIG", tmp_path / "config")
    directory = paths.CONFIG / "tuning"
    directory.mkdir(parents=True)
    (directory / "budget.toml").write_text("[trials]\nopen = 7\ngoodreads = 4\n", encoding="utf-8")
    (paths.CONFIG / "splits.json").write_text(
        json.dumps({"open": "a" * 64, "goodreads": "b" * 64}), encoding="utf-8"
    )
    return directory


@pytest.mark.parametrize("run_test", [False, True])
def test_tune_never_reads_test(
    split: GuardedSplit, tuning_dir: Path, monkeypatch: pytest.MonkeyPatch, run_test: bool
) -> None:
    (tuning_dir / "ials.toml").write_text(
        '[params.factors]\ntype = "int"\nlow = 2\nhigh = 8\n', encoding="utf-8"
    )
    monkeypatch.setattr(tune, "_load_validation_split", lambda directory, track: split)
    fits = []
    scores = []
    parts = []
    rows_expected = tune.val_subsample_rows(split, n=3)

    class Model:
        def fit(self, train: sparse.csr_matrix, factors: int, **context: object) -> None:
            assert context["track"] == "goodreads"
            assert context["candidates"] is split.candidates
            assert context["split_dir"] == str(paths.PROC / "split-goodreads")
            assert context["n_items"] == 64
            assert context["train_user_rows"] == train.shape[0] - 4
            self.factors = factors
            fits.append((self, train))

    def score(model: Model, data: GuardedSplit, part: str, *, users: np.ndarray, split_dir=None) -> SimpleNamespace:
        assert data is split
        assert part == "val"
        assert not parts
        np.testing.assert_array_equal(users, rows_expected)
        value = model.factors / 10
        scores.append(value)
        return SimpleNamespace(metrics={"ndcg@20": value})

    def final_eval(name: str, track: str, part: str, config: dict, **kwargs: object) -> Path:
        assert (name, track) == ("ials", "goodreads")
        assert len(scores) == 3
        assert len(fits) == 4
        assert fits[-1][0] is kwargs["model"]
        assert fits[-1][1] is split.train
        assert config["factors"] == fits[-1][0].factors
        assert config["factors"] / 10 == max(scores)
        record, = iter_runs()
        assert record["split_sha256"] == split.sha256
        assert record["metrics"]["space_empty"] is False
        assert kwargs["tune_run"] == record["id"]
        assert kwargs["seed"] == 5
        assert kwargs["subset"] == "all"
        parts.append(part)
        return paths.RUNS

    monkeypatch.setattr(tune, "get_model", lambda name: Model)
    monkeypatch.setattr(tune, "evaluate", score)
    monkeypatch.setattr(tune, "run_eval", final_eval)
    best = tune.tune("ials", "goodreads", 3, seed=5, subsample=3, run_test=run_test)
    assert parts == (["val", "test"] if run_test else ["val"])
    assert best["factors"] / 10 == max(scores)
    for _, matrix in fits[:-1]:
        assert matrix is fits[0][1]
        assert matrix.shape == (6, 64)
        np.testing.assert_array_equal(matrix[-4:].toarray(), split.train[-4:].toarray())


def test_empty_space_one_trial(
    split: GuardedSplit, tuning_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    directory = paths.PROC / "split-open"
    directory.mkdir(parents=True)
    (directory / "meta.json").write_text(
        json.dumps({"track": "open", "train_user_rows": split.train_user_rows}), encoding="utf-8"
    )
    for name in ("train", "val_foldin", "val_holdout"):
        sparse.save_npz(directory / f"{name}.npz", getattr(split, name))
    for name in ("val_users", "candidates", "cold_items"):
        np.save(directory / f"{name}.npy", getattr(split, name), allow_pickle=False)
    (tuning_dir / "toppop.toml").write_text("[params]\n", encoding="utf-8")
    parts = []

    def measure(name: str, track: str, part: str, config: dict, **kwargs: object) -> None:
        parts.append(part)

    monkeypatch.setattr(tune, "run_eval", measure)
    assert tune.cli_tune(["--model", "toppop", "--track", "open", "--no-test"]) == 0
    assert parts == ["val"]
    record, = iter_runs()
    assert record["split_sha256"] == split_sha256(directory)
    assert record["config"]["part"] == "val"
    assert record["config"]["trials"] == 7
    assert record["metrics"]["trials_budget"] == 7
    assert record["metrics"]["trials_done"] == 1
    assert record["metrics"]["space_empty"] is True
    assert record["metrics"]["best_params"] == {}
    table = pl.read_parquet(paths.RUNS / record["id"] / "trials.parquet")
    assert table["number"].to_list() == [0]
    assert table["params"].to_list() == ["{}"]
    assert table["value"].item() == record["metrics"]["best_ndcg@20"]
    assert table["seconds"].item() >= 0


def test_subsample_deterministic(split: GuardedSplit) -> None:
    expected = np.sort(np.random.default_rng(20261217).permutation(7)[:3])
    np.testing.assert_array_equal(tune.val_subsample_rows(split, 3), expected)
    np.testing.assert_array_equal(tune.val_subsample_rows(split, 99), np.arange(7))
    first = tune.train_user_subsample(split)
    again = tune.train_user_subsample(split)
    assert first.shape == (6, 64)
    assert (first != again).nnz == 0
    assert (first[-4:] != split.train[-4:]).nnz == 0


@pytest.mark.parametrize("name", ["textknn-base", "textknn-finetuned", "pustak-hybrid"])
def test_cold_evaluations_use_the_refit(
    name: str, split: GuardedSplit, tuning_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tuning_dir / f"{name}.toml").write_text("[params]\n", encoding="utf-8")
    monkeypatch.setattr(tune, "_load_validation_split", lambda directory, track: split)
    monkeypatch.setattr(tune, "get_model", lambda _: get_model("toppop"))
    monkeypatch.setattr(tune, "evaluate", lambda *a, **kw: SimpleNamespace(metrics={"ndcg@20": 1}))
    calls = []

    def final_eval(model_name: str, track: str, part: str, config: dict, **kwargs: object) -> Path:
        calls.append((part, kwargs["subset"], kwargs["model"]))
        return paths.RUNS

    monkeypatch.setattr(tune, "run_eval", final_eval)
    best = tune.tune(name, "open", 1)
    # The hybrid records which text vectors it used; other models have no fixed parameters here.
    assert best == ({"vectors": "finetuned"} if name == "pustak-hybrid" else {})
    assert {(part, subset) for part, subset, _ in calls} == {
        ("val", "all"), ("val", "cold_items"), ("test", "all"), ("test", "cold_items")
    }
    assert len(calls) == 4
    assert all(model is calls[0][2] for _, _, model in calls)
