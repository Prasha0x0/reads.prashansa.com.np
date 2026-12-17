"""Build user-disjoint recommendation splits.

Train and fold-in entries use the rating when it is positive. For unrated
entries, read = 4, current = 3, to_read = 2, and dnf = -1. Basket entries
have weight 4 and holdout entries have weight 1. All weights are float32.

Dated splits retain the time of each stored interaction in CSR entry order.
Train times cover the user rows only. Times are source sequence numbers for
open and microseconds since the Unix epoch for goodreads.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import tempfile
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal
from zipfile import ZIP_STORED, ZipFile, ZipInfo

import numpy as np
import polars as pl
from scipy import sparse

from pustak.paths import CONFIG, PROC
from pustak.runs import start_run

Track = Literal["open", "goodreads"]
WEIGHT_RULE = (
    "Use rating when rating > 0. Otherwise read = 4, current = 3, "
    "to_read = 2, dnf = -1. Basket entries = 4. Holdout entries = 1. All weights are float32."
)
MATRICES = ("train", "val_foldin", "val_holdout", "test_foldin", "test_holdout")
ARRAYS = ("candidates", "cold_items", "train_users", "val_users", "test_users")
EPOCH = datetime(1970, 1, 1)


@dataclass
class Split:
    train: sparse.csr_matrix
    val_foldin: sparse.csr_matrix
    val_holdout: sparse.csr_matrix
    test_foldin: sparse.csr_matrix
    test_holdout: sparse.csr_matrix
    candidates: np.ndarray
    cold_items: np.ndarray
    train_users: np.ndarray
    val_users: np.ndarray
    test_users: np.ndarray
    train_user_rows: int
    basket_rows: int
    t_cut: datetime | int | None
    order_checked: bool
    counts: dict[str, int]
    track: Track
    seed: int
    cut_quantile: float
    order_check: dict
    times: dict[str, np.ndarray]
    weight_rule: str = WEIGHT_RULE
    sha256: str = ""
    n_items: int = field(init=False)

    def __post_init__(self) -> None:
        self.n_items = self.train.shape[1]


def check_global_order(seq_user: np.ndarray) -> dict:
    """Measure user runs in source order. A run ends when the user changes."""
    users = np.asarray(seq_user)
    if users.ndim != 1:
        raise ValueError("seq_user must be one-dimensional")
    n_users = np.unique(users).size
    runs = int(bool(users.size)) + int(np.count_nonzero(users[1:] != users[:-1]))
    ratio = runs / n_users if n_users else 0.0
    share = float(np.mean(users[1:] >= users[:-1])) if users.size > 1 else None
    return {
        "rows": int(users.size),
        "users": int(n_users),
        "runs": runs,
        "runs_per_user": ratio,
        "nondecreasing_share": share,
        "order_checked": ratio >= 1.5,
    }


def _user_groups(frame: pl.DataFrame, rng: np.random.Generator) -> tuple[np.ndarray, ...]:
    history = frame.group_by("user").agg(pl.col("item").n_unique().alias("len")).sort(
        ["len", "user"]
    )
    ordered = history["user"].to_numpy()
    deciles = np.array_split(ordered, 10)
    shuffled = np.concatenate([rng.permutation(group) for group in deciles])
    slot = np.arange(shuffled.size) % 10
    return tuple(np.sort(shuffled[mask]) for mask in (slot < 8, slot == 8, slot == 9))


def _members(column: str, ids: np.ndarray) -> pl.Expr:
    return pl.col(column).is_in(pl.Series(ids).implode())


def _csr(
    frame: pl.DataFrame, owners: np.ndarray, n_items: int, *, key: str = "user", unit: bool = False
) -> sparse.csr_matrix:
    """Read unique entries already sorted by owner and item."""
    row = np.searchsorted(owners, frame[key].to_numpy())
    indptr = np.empty(owners.size + 1, dtype=np.int64)
    indptr[0] = 0
    np.cumsum(np.bincount(row, minlength=owners.size), out=indptr[1:])
    data = np.ones(frame.height, np.float32) if unit else frame["weight"].to_numpy()
    return sparse.csr_matrix(
        (data, frame["item"].to_numpy(), indptr), shape=(owners.size, n_items)
    )


def _eval_frames(
    frame: pl.DataFrame, dated: bool, rng: np.random.Generator
) -> tuple[pl.DataFrame, pl.DataFrame]:
    if dated:
        fold = frame.filter(~pl.col("post"))
        hold = frame.filter(pl.col("post") & pl.col("positive")).join(
            fold.select("user", "item"), on=["user", "item"], how="anti", maintain_order="left"
        )
        return fold, hold

    positive = np.flatnonzero(frame["positive"].to_numpy() & frame["timed"].to_numpy())
    owners = frame["user"].to_numpy()[positive]
    boundaries = np.flatnonzero(owners[1:] != owners[:-1]) + 1
    held = np.zeros(frame.height, dtype=bool)
    for group in np.split(positive, boundaries):
        if group.size:
            n = max(1, (group.size + 2) // 5)
            held[rng.choice(group, size=n, replace=False)] = True
    return frame.filter(~held), frame.filter(held)


def _evaluation(
    frame: pl.DataFrame,
    assigned: np.ndarray,
    cold_items: np.ndarray,
    candidates: np.ndarray,
    n_items: int,
    dated: bool,
    rng: np.random.Generator,
    part: str,
    counts: dict[str, int],
    times: dict[str, np.ndarray],
) -> tuple[np.ndarray, sparse.csr_matrix, sparse.csr_matrix]:
    fold, hold = _eval_frames(frame.filter(_members("user", assigned)), dated, rng)
    fold = fold.filter(~_members("item", cold_items))
    before = hold.height
    hold = hold.filter(_members("item", candidates))
    enough_fold = fold.group_by("user").len().filter(pl.col("len") >= 5)["user"].to_numpy()
    kept = np.intersect1d(enough_fold, hold["user"].to_numpy())
    counts.update({
        f"{part}_assigned": int(assigned.size),
        f"{part}_kept": int(kept.size),
        f"{part}_excluded_foldin_lt_5": int(assigned.size - enough_fold.size),
        f"{part}_excluded_no_holdout": int(enough_fold.size - kept.size),
        f"{part}_holdout_outside_candidates": before - hold.height,
    })
    fold = fold.filter(_members("user", kept))
    hold = hold.filter(_members("user", kept))
    if dated:
        times[f"{part}_foldin"] = fold["time"].to_numpy()
        times[f"{part}_holdout"] = hold["time"].to_numpy()
    return kept, _csr(fold, kept, n_items), _csr(hold, kept, n_items, unit=True)


def _catalogue_size(
    inter: pl.DataFrame, baskets: pl.DataFrame | None, n_items: int | None
) -> int:
    required = 0
    for frame in (inter, baskets):
        if frame is None or frame.is_empty():
            continue
        items = frame["item"]
        if items.null_count() or items.min() < 0:
            raise ValueError("item must contain nonnegative catalogue ids")
        required = max(required, int(items.max()) + 1)
    if n_items is None:
        return required
    if n_items < required:
        raise ValueError("item id outside catalogue")
    return n_items


def make_split(
    inter: pl.DataFrame,
    baskets: pl.DataFrame | None,
    track: Track,
    seed: int = 20261217,
    cut_quantile: float = 0.90,
    *,
    n_items: int | None = None,
) -> Split:
    """Pass the catalogue size to retain columns for works without interactions."""
    if track not in ("open", "goodreads"):
        raise ValueError("unknown track")
    if not 0.85 <= cut_quantile <= 0.95:
        raise ValueError("cut_quantile must be within [0.85, 0.95]")
    if track == "goodreads" and baskets is not None and baskets.height:
        raise ValueError("list baskets belong to the open track")
    n_items = _catalogue_size(inter, baskets, n_items)
    rng_users, rng_cold, rng_val, rng_test = (
        np.random.default_rng(s) for s in np.random.SeedSequence(seed).spawn(4)
    )
    rating = pl.col("rating")
    shelf = pl.col("shelf")
    seq = pl.col("seq")
    if track == "open":
        order = json.loads((PROC / "order-open.json").read_bytes())
        event_time = pl.when(seq >= 0).then(seq)
        missing_time = -1
    else:
        order = {"order_checked": True, "time_source": "date_updated"}
        event_time = pl.col("ts").cast(pl.Datetime("us")).cast(pl.Int64)
        missing_time = np.iinfo(np.int64).min
    dated = order["order_checked"]

    unrated = shelf.cast(pl.String).replace_strict(
        {"read": 4, "current": 3, "to_read": 2, "dnf": -1}, return_dtype=pl.Int8
    )
    frame = inter.select(
        pl.col("user").cast(pl.Int32),
        pl.col("item").cast(pl.Int32),
        seq,
        event_time.cast(pl.Int64).alias("time"),
        ((rating == 0) & (shelf == "to_read")).alias("to_read"),
        (rating > 0).alias("rated"),
        pl.when(rating > 0).then(rating).otherwise(unrated).cast(pl.Float32).alias("weight"),
        ((shelf != "dnf") & ((rating >= 4) | ((rating == 0) & (shelf == "read"))))
        .alias("positive"),
    )
    t = None
    missing = frame["time"].null_count()
    if dated and missing < frame.height:
        valid = frame["time"].drop_nulls().to_numpy()
        rank = round(cut_quantile * (valid.size - 1))
        t = int(np.partition(valid, rank)[rank])
    frame = frame.with_columns(
        (pl.lit(False) if t is None else (pl.col("time") >= t).fill_null(False)).alias("post"),
        pl.col("time").is_not_null().alias("timed"),
        pl.col("time").fill_null(missing_time),
    )
    keys = ["user", "item", "post"]
    # When a rating exists in the same period, discard competing to-read records.
    frame = (
        frame.filter(~(pl.col("to_read") & pl.col("rated").any().over(keys)))
        .sort([*keys, "time", "seq"], maintain_order=True)
        .unique(keys, keep="last", maintain_order=True)
        .drop("seq", "to_read", "rated")
    )
    train_users, val_ids, test_ids = _user_groups(frame, rng_users)
    observed = frame["item"].unique().to_numpy()
    if baskets is not None:
        baskets = baskets.select(pl.col("basket", "item").cast(pl.Int32)).unique()
        observed = np.union1d(observed, baskets["item"].unique().to_numpy())
    observed = np.sort(observed)
    cold = np.sort(rng_cold.choice(observed, size=observed.size // 50, replace=False))

    counts = {
        "input_interactions": inter.height,
        "duplicates_removed": inter.height - frame.height,
        "missing_time": missing,
        "cold_items": int(cold.size),
    }
    train_frame = frame.filter(
        ~pl.col("post") & _members("user", train_users) & ~_members("item", cold)
    )
    times = {"train": train_frame["time"].to_numpy()} if dated else {}
    train = _csr(train_frame, train_users, n_items)
    del train_frame
    basket_rows = 0
    if baskets is not None:
        basket_ids = np.sort(baskets["basket"].unique().to_numpy())
        basket_rows = int(basket_ids.size)
        entries = baskets.filter(~_members("item", cold)).sort(["basket", "item"])
        entries = entries.with_columns(pl.lit(4.0, dtype=pl.Float32).alias("weight"))
        lists = _csr(entries, basket_ids, n_items, key="basket")
        train = sparse.vstack((train, lists), format="csr")
    candidates = np.union1d(np.unique(train.indices), cold).astype(np.int32, copy=False)
    counts.update(
        train_user_rows=int(train_users.size),
        basket_rows=basket_rows,
        train_entries=train.nnz,
        candidates=int(candidates.size),
    )
    val_users, val_foldin, val_holdout = _evaluation(
        frame, val_ids, cold, candidates, n_items, dated, rng_val, "val", counts, times
    )
    test_users, test_foldin, test_holdout = _evaluation(
        frame, test_ids, cold, candidates, n_items, dated, rng_test, "test", counts, times
    )
    t_cut = EPOCH + timedelta(microseconds=t) if track == "goodreads" and t is not None else t
    return Split(
        train=train, val_foldin=val_foldin, val_holdout=val_holdout,
        test_foldin=test_foldin, test_holdout=test_holdout, candidates=candidates,
        cold_items=cold, train_users=train_users, val_users=val_users, test_users=test_users,
        train_user_rows=int(train_users.size), basket_rows=basket_rows, t_cut=t_cut,
        order_checked=dated, counts=counts, track=track, seed=seed, cut_quantile=cut_quantile,
        order_check=order, times=times,
    )


def audit(split: Split) -> dict[str, int]:
    """Count violations using the stored entries and their source times."""
    val, test = split.val_users, split.test_users
    cold = np.zeros(split.train.shape[1], dtype=bool)
    cold[split.cold_items] = True
    candidate = np.zeros_like(cold)
    candidate[split.candidates] = True
    result = {
        "train_eval_user_overlap": np.intersect1d(split.train_users, np.union1d(val, test)).size,
        "val_test_user_overlap": np.intersect1d(val, test).size,
        "train_at_or_after_cut": 0,
        "foldin_at_or_after_cut": 0,
        "holdout_before_cut": 0,
        "time_entry_count_mismatch": 0,
        "cold_in_train": int(np.count_nonzero(cold[split.train.indices])),
        "cold_in_foldin": 0,
        "holdout_outside_candidates": 0,
    }
    cut = split.t_cut
    if isinstance(cut, datetime):
        if cut.tzinfo is not None:
            cut = cut.astimezone(UTC).replace(tzinfo=None)
        cut = (cut - EPOCH) // timedelta(microseconds=1)
    for name in MATRICES:
        matrix = getattr(split, name)
        if name.endswith("foldin"):
            result["cold_in_foldin"] += int(np.count_nonzero(cold[matrix.indices]))
        if name.endswith("holdout"):
            result["holdout_outside_candidates"] += int(np.count_nonzero(~candidate[matrix.indices]))
        if not split.order_checked:
            continue
        expected = int(matrix.indptr[split.train_user_rows]) if name == "train" else matrix.nnz
        times = split.times[name]
        result["time_entry_count_mismatch"] += abs(expected - times.size)
        if cut is None:
            missing_time = -1 if split.track == "open" else np.iinfo(np.int64).min
            if name.endswith("holdout"):
                result["holdout_before_cut"] += times.size
            else:
                result["time_entry_count_mismatch"] += int(np.count_nonzero(times != missing_time))
        elif name.endswith("holdout"):
            result["holdout_before_cut"] += int(np.count_nonzero(times < cut))
        else:
            key = "train_at_or_after_cut" if name == "train" else "foldin_at_or_after_cut"
            result[key] += int(np.count_nonzero(times >= cut))
    return result


def _json_bytes(value: dict) -> bytes:
    return (json.dumps(value, sort_keys=True, indent=2, allow_nan=False) + "\n").encode("utf-8")


def _write_matrix(path: Path, matrix: sparse.csr_matrix) -> None:
    sparse.save_npz(path, matrix, compressed=False)
    fixed = (1980, 1, 1, 0, 0, 0)
    with ZipFile(path) as src:
        if all(info.date_time == fixed for info in src.infolist()):
            return
        replacement = path.with_suffix(".tmp")
        with ZipFile(replacement, "w", compression=ZIP_STORED) as dest:
            for info in src.infolist():
                entry = ZipInfo(info.filename, (2000, 1, 1, 0, 0, 0))
                with src.open(info) as reader, dest.open(entry, "w", force_zip64=True) as writer:
                    shutil.copyfileobj(reader, writer, length=1 << 20)
    replacement.replace(path)


def split_sha256(dir: Path) -> str:
    directory = Path(dir)
    digest = hashlib.sha256()
    for name in sorted(p.relative_to(directory).as_posix() for p in directory.rglob("*")
                       if p.is_file()):
        digest.update(name.encode("utf-8"))
        with (directory / name).open("rb") as stream:
            while block := stream.read(1 << 20):
                digest.update(block)
    return digest.hexdigest()


def save_split(
    split: Split, dir: Path, *, track: Track | None = None, splits_json: Path = CONFIG / "splits.json"
) -> str:
    """Publish a complete split and update its entry in the shared registry."""
    track = split.track if track is None else track
    if track != split.track:
        raise ValueError("registry track differs from split track")
    directory, registry = Path(dir), Path(splits_json)
    directory.parent.mkdir(parents=True, exist_ok=True)
    registry.parent.mkdir(parents=True, exist_ok=True)
    meta = {name: getattr(split, name) for name in (
        "track", "order_checked", "order_check", "counts", "weight_rule", "seed",
        "cut_quantile", "train_user_rows", "basket_rows",
    )}
    meta["t_cut"] = split.t_cut.isoformat() if isinstance(split.t_cut, datetime) else split.t_cut
    with tempfile.TemporaryDirectory(dir=directory.parent) as tmp:
        stage = Path(tmp) / "split"
        stage.mkdir()
        for name in MATRICES:
            _write_matrix(stage / f"{name}.npz", getattr(split, name))
        for name in ARRAYS:
            np.save(stage / f"{name}.npy", getattr(split, name), allow_pickle=False)
        for name, times in split.times.items():
            np.save(stage / f"{name}_time.npy", times, allow_pickle=False)
        (stage / "meta.json").write_bytes(_json_bytes(meta))
        sha = split_sha256(stage)

        import fcntl

        lock = os.open(registry.parent, os.O_RDONLY)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX)
            records = json.loads(registry.read_bytes()) if registry.exists() else {}
            records[track] = sha
            previous = Path(tmp) / "previous"
            with tempfile.NamedTemporaryFile(dir=registry.parent, delete=False) as out:
                pending = Path(out.name)
                out.write(_json_bytes(records))
            try:
                if directory.exists():
                    directory.rename(previous)
                try:
                    stage.rename(directory)
                    pending.replace(registry)
                except BaseException:
                    if directory.exists():
                        directory.rename(stage)
                    if previous.exists():
                        previous.rename(directory)
                    raise
            finally:
                pending.unlink(missing_ok=True)
        finally:
            os.close(lock)
    split.sha256 = sha
    return sha


def load_split(dir: Path) -> Split:
    directory = Path(dir)
    meta = json.loads((directory / "meta.json").read_bytes())
    if isinstance(meta["t_cut"], str):
        meta["t_cut"] = datetime.fromisoformat(meta["t_cut"])
    times = {}
    for name in MATRICES:
        meta[name] = sparse.load_npz(directory / f"{name}.npz")
        if meta["order_checked"]:
            times[name] = np.load(directory / f"{name}_time.npy", allow_pickle=False)
    for name in ARRAYS:
        meta[name] = np.load(directory / f"{name}.npy", allow_pickle=False)
    return Split(**meta, times=times, sha256=split_sha256(directory))


def cli_splits(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak splits")
    parser.add_argument("--track", choices=("open", "goodreads"), required=True)
    parser.add_argument("--cut-quantile", type=float, default=0.90)
    parser.add_argument("--seed", type=int, default=20261217)
    args = parser.parse_args(argv)
    track = args.track
    n = pl.scan_parquet(PROC / "catalogue.parquet").select(pl.len()).collect().item()
    inter = pl.read_parquet(PROC / f"interactions-{track}.parquet")
    baskets = pl.read_parquet(PROC / "baskets.parquet") if track == "open" else None
    split = make_split(inter, baskets, track, args.seed, args.cut_quantile, n_items=n)
    checks = audit(split)
    if any(checks.values()):
        raise ValueError(f"split failed leakage audit: {checks}")
    sha = save_split(split, PROC / f"split-{track}", track=track, splits_json=CONFIG / "splits.json")
    run = start_run("split", track, "split", "data", vars(args), split_sha256=sha)
    run.log(counts=split.counts, audit=checks, order_check=split.order_check)
    run.finish()
    return 0
