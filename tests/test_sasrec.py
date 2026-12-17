from __future__ import annotations

import json
import math
from collections.abc import Iterator
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import polars as pl
import pytest
from scipy.sparse import csr_matrix

torch = pytest.importorskip("torch")

from pustak.models.base import REGISTRY
from pustak.models.sasrec import SASRec, _Encoder, gbce_beta, gbce_loss, sequences_for
from pustak.splits import load_split, make_split, save_split


@pytest.fixture
def cpu(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        with torch.random.fork_rng(devices=[]):
            torch.manual_seed(7)
            yield
    finally:
        torch.set_num_threads(threads)


def test_sasrec_masks_padding(cpu: None) -> None:
    net = _Encoder(n_items=5, dim=8, blocks=2, heads=2, dropout=0).eval()
    with torch.no_grad():
        ref = net(torch.tensor([[1, 2, 3]]))
        padded = net(torch.tensor([[0, 1, 2, 3, 0], [0, 0, 0, 0, 0]]))
        changed = net(torch.tensor([[1, 2, 4]]))
    torch.testing.assert_close(padded[0, 1:4], ref[0])
    torch.testing.assert_close(changed[:, :2], ref[:, :2])
    assert torch.count_nonzero(padded[1]) == 0
    assert torch.count_nonzero(padded[0, [0, 4]]) == 0


def test_gbce_beta_formula() -> None:
    positive = torch.tensor([0.0, -1000.0], requires_grad=True)
    negative = torch.tensor([[0.0, 0.0], [1000.0, 1000.0]], requires_grad=True)
    for t in (0.0, 0.75, 1.0):
        alpha = 2 / 10
        assert gbce_beta(2, 11, t) == pytest.approx(alpha * (t * (1 - 1 / alpha) + 1 / alpha))
    beta = gbce_beta(2, 11, 0.75)
    loss = gbce_loss(positive, negative, beta)
    assert loss.item() == pytest.approx((beta + 2) * (math.log(2) + 1000) / 2)
    loss.backward()
    assert torch.isfinite(positive.grad).all() and torch.isfinite(negative.grad).all()


def test_sasrec_overfits_tiny_sequence(cpu: None, tmp_path: Path) -> None:
    # Rotate the starting point so each transition also occurs at position zero.
    users = np.arange(200, dtype=np.int32)
    phase = np.arange(4)
    item = (users[:, None] + phase) % 4 + 1
    inter = pl.DataFrame({
        "user": np.repeat(users, 4),
        "item": item.ravel(),
        "seq": np.tile(phase, len(users)),
        "ts": np.tile(phase, len(users)),
        "rating": np.full(item.size, 5),
        "shelf": ["read"] * item.size,
    })
    inter.write_parquet(tmp_path / "interactions-open.parquet")
    directory = tmp_path / "split-open"
    directory.mkdir()
    (directory / "meta.json").write_text(
        json.dumps({"track": "open", "t_cut": 4, "basket_rows": 0}), encoding="utf-8"
    )
    np.save(directory / "train_users.npy", users)
    train = csr_matrix(
        (np.full(item.size, 5.0), (np.repeat(users, 4), item.ravel())), shape=(200, 5)
    )
    model = REGISTRY["sasrec"]()
    assert isinstance(model, SASRec)
    model.fit(
        train, track="open", split_dir=directory, train_user_rows=200, n_items=5,
        candidates=np.arange(1, 5), dim=16, heads=2, blocks=1, dropout=0.0,
        negatives=4, lr=0.008, epochs=1, batch_size=1, seed=21,
    )
    # One epoch over 200 users gives exactly 200 optimizer steps.
    queries = csr_matrix((np.ones(4), (phase, phase + 1)), shape=(4, 5))
    scores = model.scores(queries)
    assert scores.dtype == np.float32
    np.testing.assert_array_equal(1 + scores[:, 1:].argmax(axis=1), [2, 3, 4, 1])


def test_sequences_ordered_by_time(tmp_path: Path) -> None:
    origin = datetime(2020, 1, 1)
    raw = []
    for user in range(20):
        items = [4, 2, 3, 1, 0, 5, 6, 7]
        if user % 2:
            items[0], items[1] = items[1], items[0]
        for seq, item in enumerate(items):
            day = [0, 0, 1, 2, 3, 4, 5, 6][seq]
            raw.append((user, item, 5, "read", origin + timedelta(days=day), seq))
    # Helper readers make item 7 a candidate (it has train evidence before the cut), so the
    # original readers can enter evaluation with item 7 as their holdout.
    for user in range(100, 140):
        raw.append((user, 7, 5, "read", origin + timedelta(days=1), 0))
    columns = ["user", "item", "rating", "shelf", "ts", "seq"]
    frame = pl.DataFrame(raw[::-1], schema=columns, orient="row")
    split = make_split(frame, None, "goodreads", seed=1, n_items=9)
    directory = tmp_path / "split-goodreads"
    save_split(split, directory, splits_json=tmp_path / "splits.json")
    split = load_split(directory)
    # The extra pre-cut item is absent from the split. The later duplicate
    # would move item 4 to the end if timestamps were filtered after dedup.
    extra = pl.DataFrame(
        [(u, i, 5, "read", when, 99) for u in range(20)
         for i, when in ((8, origin), (4, origin + timedelta(days=30)))],
        schema=columns, orient="row",
    )
    pl.concat([frame, extra]).write_parquet(tmp_path / "interactions-goodreads.parquet")
    checked = 0
    for part in ("train", "val", "test"):
        users = getattr(split, f"{part}_users")
        histories = sequences_for(split, part, directory, "goodreads")
        assert len(histories) == len(users)
        for user, history in zip(users, histories, strict=True):
            if user >= 100:
                continue
            full = ([2, 4] if user % 2 else [4, 2]) + [3, 1, 0, 5, 6, 7]
            assert len(history) >= 5
            assert history == full[: len(history)]
            checked += 1
    assert checked > 0
