from __future__ import annotations

import json
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import polars as pl
import pytest
from scipy import sparse

from pustak import splits

START = datetime(2020, 1, 1)


def interactions(*, grouped: bool = False, all_positive: bool = False) -> pl.DataFrame:
    rows = []
    for user in range(200):
        for step in range(20):
            item = (user + step) % 50
            rating, shelf = (5, "read")
            if not all_positive:
                rating, shelf = {
                    0: (0, "read"),
                    1: (0, "current"),
                    2: (0, "to_read"),
                    3: (0, "dnf"),
                    4: (1, "read"),
                    5: (2, "read"),
                    6: (3, "read"),
                    7: (4, "read"),
                    18: (0, "read"),
                    19: (1, "read"),
                }.get(step, (5, "read"))
            seq = user * 20 + step if grouped else step * 200 + user
            rows.append((user, item, rating, shelf, START + timedelta(days=step), seq))
    return pl.DataFrame(
        rows, orient="row", schema={
            "user": pl.Int32, "item": pl.Int32, "rating": pl.Int8,
            "shelf": pl.Enum(["read", "to_read", "current", "dnf"]),
            "ts": pl.Datetime("us"), "seq": pl.Int64,
        },
    )


@pytest.fixture(scope="module")
def frame() -> pl.DataFrame:
    return interactions()


@pytest.fixture(scope="module")
def dated(frame: pl.DataFrame) -> splits.Split:
    return splits.make_split(frame, None, "goodreads", n_items=60)


@pytest.fixture(autouse=True)
def open_report(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(splits, "PROC", tmp_path)
    path = tmp_path / "order-open.json"
    path.write_text('{"order_checked": true}', encoding="utf-8")
    return path


def parts(s: splits.Split):
    return (
        (s.val_users, s.val_foldin, s.val_holdout),
        (s.test_users, s.test_foldin, s.test_holdout),
    )


def test_users_disjoint(dated: splits.Split) -> None:
    ids = np.concatenate((dated.train_users, dated.val_users, dated.test_users))
    assert ids.size == np.unique(ids).size == 200
    assert [len(x) for x in (dated.train_users, dated.val_users, dated.test_users)] == [160, 20, 20]
    assert ids.dtype == np.int32


@pytest.mark.parametrize("track", ["goodreads", "open"])
def test_no_future_in_train(frame: pl.DataFrame, track: splits.Track) -> None:
    s = splits.make_split(frame, None, track, n_items=60)
    assert s.order_checked
    clock = "ts" if track == "goodreads" else "seq"
    lookup = {(u, i): t for u, i, t in frame.select("user", "item", clock).iter_rows()}
    for users, matrix, early in (
        (s.train_users, s.train, True),
        (s.val_users, s.val_foldin, True),
        (s.val_users, s.val_holdout, False),
        (s.test_users, s.test_foldin, True),
        (s.test_users, s.test_holdout, False),
    ):
        assert matrix.nnz > 0
        for row, item in zip(*matrix.nonzero(), strict=True):
            assert (lookup[users[row], item] < s.t_cut) == early
    assert not any(splits.audit(s).values())


def test_audit_counts_time_violations(dated: splits.Split) -> None:
    times = {k: v.copy() for k, v in dated.times.items()}
    for name, values in times.items():
        values[0] = np.iinfo(np.int64).min if name.endswith("holdout") else np.iinfo(np.int64).max
    counts = splits.audit(replace(dated, times=times))
    assert counts["train_at_or_after_cut"] == 1
    assert counts["foldin_at_or_after_cut"] == 2
    assert counts["holdout_before_cut"] == 2


def test_holdout_positive_only(dated: splits.Split, frame: pl.DataFrame) -> None:
    positive = set(
        frame.filter(
            (pl.col("rating") >= 4) | ((pl.col("rating") == 0) & (pl.col("shelf") == "read"))
        ).select("user", "item").iter_rows()
    )
    for users, fold, hold in parts(dated):
        assert hold.nnz and np.all(hold.data == 1)
        assert fold.multiply(hold).nnz == 0
        for r, item in zip(*hold.nonzero(), strict=True):
            assert (users[r], item) in positive


def test_eval_user_minimums(frame: pl.DataFrame) -> None:
    thin = frame.filter(pl.col("ts") <= START + timedelta(days=4))
    s = splits.make_split(thin, None, "goodreads", cut_quantile=0.9, n_items=60)
    assert s.t_cut == START + timedelta(days=4)
    for part in ("val", "test"):
        assert s.counts[f"{part}_excluded_foldin_lt_5"] == 20
        assert getattr(s, f"{part}_foldin").shape == (0, 60)


def test_cold_items_absent_from_train_and_foldin(frame: pl.DataFrame) -> None:
    baskets = pl.DataFrame({"basket": [91] * 50, "item": range(50)})
    s = splits.make_split(frame, baskets, "open", n_items=60)
    assert len(s.cold_items) == 1
    for matrix in (s.train, s.val_foldin, s.test_foldin):
        assert matrix[:, s.cold_items].nnz == 0
    assert s.train[-1].nnz == 49


def test_baskets_only_in_train(frame: pl.DataFrame) -> None:
    baskets = pl.DataFrame({"basket": [90, 15, 90, 90], "item": [51, 52, 53, 51]})
    s = splits.make_split(frame, baskets, "open", n_items=60)
    assert (s.train_user_rows, s.basket_rows) == (160, 2)
    assert s.train.shape == (162, 60)
    for i, expected in enumerate(([52], [51, 53])):
        basket = s.train[s.train_user_rows + i]
        assert set(basket.indices) == set(expected) - set(s.cold_items)
        assert np.all(basket.data == 4)
    for _, fold, hold in parts(s):
        assert fold[:, 50:].nnz == hold[:, 50:].nnz == 0
    assert s.train[:160, 50:].nnz == 0


def test_holdout_restricted_to_candidates(frame: pl.DataFrame) -> None:
    special = frame.with_columns(
        pl.when(pl.col("ts") == START + timedelta(days=18))
        .then(50 + pl.col("user") % 4).otherwise(pl.col("item")).alias("item")
    )
    s = splits.make_split(special, None, "goodreads", n_items=60)
    seen = np.union1d(s.train.indices, s.cold_items)
    np.testing.assert_array_equal(s.candidates, seen)
    for part in ("val", "test"):
        assert s.counts[f"{part}_holdout_outside_candidates"] > 0
        hold = getattr(s, f"{part}_holdout")
        assert np.isin(hold.indices, seen).all()


def test_cold_items_in_candidates(dated: splits.Split) -> None:
    assert dated.cold_items.size == 1
    assert np.isin(dated.cold_items, dated.candidates).all()
    assert np.all(dated.candidates < 50)


def test_order_check_grouped_by_user(open_report: Path) -> None:
    report = splits.check_global_order(np.repeat(np.arange(200), 10))
    open_report.write_text(json.dumps(report), encoding="utf-8")
    # Filtered interactions interleave users even though the raw report failed.
    s = splits.make_split(interactions().reverse(), None, "open", n_items=60)
    assert s.t_cut is None
    assert s.order_checked is False
    assert s.order_check == report
    assert s.order_check["runs"] == s.order_check["users"] == 200
    assert s.order_check["nondecreasing_share"] == 1
    assert s.order_check["runs_per_user"] == 1
    report = splits.check_global_order(np.array([3, 2, 3]))
    assert report["runs_per_user"] == 1.5
    assert report["order_checked"]
    assert report["nondecreasing_share"] == 0.5


def test_fallback_holdout_is_20_percent_of_positives(open_report: Path) -> None:
    open_report.write_text('{"order_checked": false}', encoding="utf-8")
    frame = interactions(grouped=True, all_positive=True)
    s = splits.make_split(frame, None, "open", n_items=60)
    for users, fold, hold in parts(s):
        assert users.size == 20
        assert np.all(np.diff(hold.indptr) == 4)
        assert fold.multiply(hold).nnz == 0
        assert np.all(np.diff(fold.indptr) >= 15)


def test_weights_rule(dated: splits.Split, frame: pl.DataFrame) -> None:
    unrated = {"read": 4, "current": 3, "to_read": 2, "dnf": -1}
    weight = {(u, i): r or unrated[s] for u, i, r, s in
              frame.select("user", "item", "rating", "shelf").iter_rows()}
    assert "dnf = -1" in dated.weight_rule
    for users, matrix in (
        (dated.train_users, dated.train),
        (dated.val_users, dated.val_foldin),
        (dated.test_users, dated.test_foldin),
    ):
        assert isinstance(matrix, sparse.csr_matrix)
        assert matrix.has_sorted_indices
        assert matrix.dtype == np.float32
        assert set(matrix.data) == {-1, 1, 2, 3, 4, 5}
        for r, item in zip(*matrix.nonzero(), strict=True):
            assert matrix[r, item] == weight[users[r], item]


def test_duplicate_keeps_latest(frame: pl.DataFrame) -> None:
    later = frame.filter(pl.col("ts") == START).with_columns(
        pl.lit(2, dtype=pl.Int8).alias("rating"),
        (pl.col("ts") + pl.duration(hours=1)).alias("ts"),
    )
    s = splits.make_split(pl.concat([later, frame]), None, "goodreads", n_items=60)
    assert s.counts["duplicates_removed"] == 200
    for row, user in enumerate(s.train_users):
        item = user % 50
        if item not in s.cold_items:
            assert s.train[row, item] == 2


def test_dedup_respects_cut_and_rating_priority(frame: pl.DataFrame) -> None:
    first = frame.filter(pl.col("ts") == START).with_columns(
        pl.lit(3, dtype=pl.Int8).alias("rating")
    )
    wishlist = first.with_columns(
        pl.lit(0, dtype=pl.Int8).alias("rating"),
        pl.lit("to_read").cast(frame.schema["shelf"]).alias("shelf"),
        (pl.col("ts") + pl.duration(hours=2)).alias("ts"),
    )
    later = first.with_columns(
        pl.lit(5, dtype=pl.Int8).alias("rating"),
        (pl.col("ts") + pl.duration(days=25)).alias("ts"),
    )
    source = pl.concat([frame.filter(pl.col("ts") != START), first, wishlist, later])
    s = splits.make_split(source, None, "goodreads")
    for users, fold, hold in parts(s):
        assert users.size
        for row, user in enumerate(users):
            item = user % 50
            assert hold[row, item] == 0
            if item not in s.cold_items:
                assert fold[row, item] == 3
    for row, user in enumerate(s.train_users):
        item = user % 50
        if item not in s.cold_items:
            assert s.train[row, item] == 3


def test_undated_open_rows_do_not_shift_cut(frame: pl.DataFrame) -> None:
    wishlist = frame.with_columns(
        (pl.col("item") + 50).alias("item"),
        pl.lit(-1, dtype=pl.Int64).alias("seq"),
        pl.lit(None, dtype=frame.schema["ts"]).alias("ts"),
        pl.lit(0, dtype=pl.Int8).alias("rating"),
        pl.lit("to_read").cast(frame.schema["shelf"]).alias("shelf"),
    )
    s = splits.make_split(pl.concat([frame, wishlist]), None, "open")
    assert s.t_cut == round(0.9 * (frame.height - 1))
    assert s.counts["missing_time"] == wishlist.height
    assert s.train[:, 50:].nnz
    for users, fold, hold in parts(s):
        assert users.size and fold[:, 50:].nnz
        assert hold[:, 50:].nnz == 0
    assert not any(splits.audit(s).values())
    undated = splits.make_split(wishlist, None, "open")
    assert undated.t_cut is None and undated.train.nnz
    assert not any(splits.audit(undated).values())


@pytest.mark.parametrize("quantile", [0.8499, 0.85, 0.95, 0.9501, float("nan")])
def test_cut_quantile_range(frame: pl.DataFrame, quantile: float) -> None:
    if 0.85 <= quantile <= 0.95:
        assert splits.make_split(frame, None, "goodreads", cut_quantile=quantile).cut_quantile == (
            quantile
        )
    else:
        with pytest.raises(ValueError, match="cut_quantile"):
            splits.make_split(frame, None, "goodreads", cut_quantile=quantile)


def test_split_is_deterministic(frame: pl.DataFrame, tmp_path: Path) -> None:
    hashes = []
    for k, source in enumerate((frame, frame.reverse())):
        directory = tmp_path / str(k)
        s = splits.make_split(source, None, "goodreads", seed=12, n_items=60)
        sha = splits.save_split(s, directory, track="goodreads", splits_json=tmp_path / "r")
        hashes.append(sha)
        loaded = splits.load_split(directory)
        assert loaded.sha256 == sha == splits.split_sha256(directory)
        assert loaded.n_items == s.n_items == 60
        assert not any(splits.audit(loaded).values())
        assert loaded.t_cut == s.t_cut
        assert loaded.counts == s.counts
        for name in splits.ARRAYS:
            np.testing.assert_array_equal(getattr(loaded, name), getattr(s, name))
        for name in splits.MATRICES:
            lhs, rhs = getattr(loaded, name), getattr(s, name)
            assert lhs.shape == rhs.shape and (lhs != rhs).nnz == 0
            np.testing.assert_array_equal(loaded.times[name], s.times[name])
    assert hashes[0] == hashes[1]
    (directory / "extra").write_bytes(b"additional file")
    assert splits.load_split(directory).sha256 != hashes[-1]


def test_splits_json_written(dated: splits.Split, tmp_path: Path) -> None:
    registry = tmp_path / "splits.json"
    registry.write_text('{"open": "existing"}', encoding="utf-8")
    sha = splits.save_split(dated, tmp_path / "split", track="goodreads", splits_json=registry)
    expected = json.dumps({"goodreads": sha, "open": "existing"}, sort_keys=True, indent=2) + "\n"
    assert registry.read_bytes() == expected.encode("utf-8")


def test_cli_splits(frame: pl.DataFrame, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    frame.write_parquet(tmp_path / "interactions-open.parquet")
    pl.DataFrame({"basket": [4, 4], "item": [50, 51]}).write_parquet(tmp_path / "baskets.parquet")
    pl.DataFrame({"id": range(60)}).write_parquet(tmp_path / "catalogue.parquet")
    monkeypatch.setattr(splits, "PROC", tmp_path)
    monkeypatch.setattr(splits, "CONFIG", tmp_path)
    record = {}

    class Run:
        def log(self, **metrics) -> None:
            record.update(metrics)

        def finish(self) -> None:
            record["finished"] = True

    def start(*args, **kwargs) -> Run:
        record.update(args=args, **kwargs)
        return Run()

    monkeypatch.setattr(splits, "start_run", start)
    assert splits.cli_splits(["--track", "open", "--seed", "17"]) == 0
    directory = tmp_path / "split-open"
    s = splits.load_split(directory)
    assert record["args"][:4] == ("split", "open", "split", "data")
    assert record["split_sha256"] == splits.split_sha256(directory)
    assert record["finished"] and not any(record["audit"].values())
    assert record["counts"] == s.counts and record["order_check"] == s.order_check
    assert s.train.shape[1] == 60 and s.seed == 17
