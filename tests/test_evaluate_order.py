from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import polars as pl
import pytest
from scipy.sparse import csr_matrix

from pustak.evaluate import evaluate
from pustak.models.base import BaseRecommender


def _split() -> SimpleNamespace:
    # Every fold-in has the same CSR entries. Only the reader and part identify the order.
    foldin = csr_matrix(np.tile([1, 1, 1, 0, 0], (3, 1)), dtype=np.float32)
    holdout = csr_matrix(
        (np.ones(3, dtype=np.float32), ([0, 1, 2], [4, 3, 4])), shape=foldin.shape
    )
    return SimpleNamespace(
        train=foldin.copy(),
        val_foldin=foldin,
        val_holdout=holdout,
        val_users=np.array([10, 30, 50]),
        test_foldin=foldin.copy(),
        test_holdout=holdout.copy(),
        test_users=np.array([20, 40, 60]),
        candidates=np.arange(5),
        cold_items=np.array([4]),
    )


def test_evaluate_scores_ordered_foldin_blocks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pytest.importorskip("torch")
    from pustak.models import sasrec

    split = _split()
    directory = tmp_path / "custom-split"
    directory.mkdir()
    (directory / "meta.json").write_text(
        json.dumps({"track": "open", "t_cut": 10}), encoding="utf-8"
    )
    orders = {
        10: [2, 0, 1], 30: [2, 1, 0], 50: [1, 2, 0],
        20: [1, 0, 2], 40: [0, 2, 1], 60: [2, 1, 0],
    }
    events = [
        (user, item, seq, seq, 5)
        for user, history in orders.items()
        for seq, item in enumerate(history)
    ]
    # A post-cut repeat must not move this item to the end of reader 50's history.
    events.append((50, 1, 10, 10, 5))
    pl.DataFrame(
        events[::-1], schema=["user", "item", "seq", "ts", "rating"], orient="row"
    ).write_parquet(tmp_path / "interactions-open.parquet")

    model = sasrec.SASRec()
    model.track = "open"
    model.n_items = 5
    model.net = object()
    seen = []

    def record(histories: list[list[int]], out: np.ndarray) -> None:
        assert len(histories) == 1
        seen.extend(histories)
        out.fill(0)

    monkeypatch.setattr(model, "_score_block", record)
    monkeypatch.setattr(sasrec, "SCORE_ROWS", 1)
    for part in ("val", "test"):
        seen.clear()
        result = evaluate(
            model, split, part, ks=(1,), batch=2, subset="cold_items",
            users=np.array([2, 1, 0, 2]), split_dir=directory,
        )
        users = getattr(split, f"{part}_users")[[2, 0, 2]]
        assert result.per_user["user"].to_list() == users.tolist()
        assert seen == [orders[user] for user in users]
        assert model.rows is None and model.part is None


def test_missing_parquet_warns_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog) -> None:
    pytest.importorskip("torch")
    from pustak.models import sasrec

    split = _split()
    split.t_cut = None
    monkeypatch.setattr(sasrec.paths, "PROC", tmp_path)
    sasrec._warn_missing_interactions.cache_clear()
    try:
        for part in ("val", "test"):
            histories = sasrec.sequences_for(split, part, tmp_path / "custom-split", "open")
            assert histories == [[0, 1, 2]] * 3
        assert sum("Using CSR item id order" in record.message for record in caplog.records) == 1
    finally:
        sasrec._warn_missing_interactions.cache_clear()


def test_nonsequential_evaluation_preserves_results() -> None:
    class ItemScores(BaseRecommender):
        def scores(self, foldin: csr_matrix) -> np.ndarray:
            return np.broadcast_to(np.arange(foldin.shape[1], dtype=np.float32), foldin.shape)

    model = ItemScores()
    split = _split()
    users = np.array([2, 1, 0])
    options = dict(ks=(1, 2), users=users, batch=2, pop=np.ones(5, dtype=np.int64))
    # A duck-typed model with only the original ranking entry point.
    original = evaluate(SimpleNamespace(topk=model.topk), split, "val", **options)
    actual = evaluate(model, split, "val", **options)
    assert original.per_user["row"].to_list() == users.tolist()
    assert original.per_user["recall@1"].to_list() == [1.0, 0.0, 1.0]
    assert actual.per_user.equals(original.per_user)
    assert actual.metrics == original.metrics
