"""Fit a causal next-item model to ordered reading histories."""

from __future__ import annotations

import hashlib
import json
import logging
import math
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime
from functools import cache
from pathlib import Path
from typing import Any

import numpy as np
import polars as pl
import torch
from scipy.sparse import csr_matrix, load_npz
from torch import Tensor, nn
from torch.nn import functional as F

from pustak import paths
from pustak.models.base import BaseRecommender, RowContext, register
from pustak.splits import Split

LOG = logging.getLogger(__name__)
MAX_LENGTH = 200
SCORE_ROWS = 512
SCORE_ITEMS = 8192
# Elements of the negative-score tensor per micro-batch. A small budget keeps CPU runs and
# tests light; on a GPU a larger one fills the device (gradients accumulate the same way).
MICRO_ELEMENTS = {"cpu": 8_388_608, "cuda": 268_435_456}


@cache
def _warn_missing_interactions() -> None:
    LOG.warning("SASRec has no interactions parquet. Using CSR item id order.")


def _csr_sequences(matrix: csr_matrix, *, training: bool) -> list[list[int]]:
    result = []
    for lo, hi in zip(matrix.indptr[:-1], matrix.indptr[1:], strict=True):
        weights = matrix.data[lo:hi]
        keep = weights >= 3 if training else weights != 0
        result.append(np.unique(matrix.indices[lo:hi][keep]).tolist())
    return result


def _directory(track: str, split_dir: str | Path | None) -> Path:
    return paths.PROC / f"split-{track}" if split_dir is None else Path(split_dir)


def _meta(directory: Path, track: str) -> dict:
    meta = json.loads((directory / "meta.json").read_text(encoding="utf-8"))
    if meta["track"] != track:
        raise ValueError("SASRec split track differs from the requested track")
    if isinstance(meta["t_cut"], str):
        meta["t_cut"] = datetime.fromisoformat(meta["t_cut"])
    return meta


def _ordered(
    matrix: csr_matrix,
    users: np.ndarray,
    track: str,
    directory: Path,
    cut: datetime | int | None,
    *,
    training: bool,
) -> list[list[int]]:
    if matrix.shape[0] != len(users):
        raise ValueError("SASRec needs one split user id per sequence row")
    filename = f"interactions-{track}.parquet"
    source = directory.parent / filename
    if not source.is_file():
        source = paths.PROC / filename
    if not source.is_file():
        _warn_missing_interactions()
        return _csr_sequences(matrix, training=training)

    keep = matrix.data >= 3 if training else matrix.data != 0
    row = np.repeat(np.arange(len(users), dtype=np.int32), np.diff(matrix.indptr))[keep]
    members = pl.DataFrame({
        "user": users[row].astype(np.int32, copy=False),
        "item": matrix.indices[keep].astype(np.int32, copy=False),
        "row": row,
    })
    events = pl.scan_parquet(source)
    if cut is not None:
        if track == "goodreads":
            events = events.filter((pl.col("ts") < cut) | pl.col("ts").is_null())
        else:
            events = events.filter((pl.col("seq") < cut) | pl.col("seq").is_null())
    events = events.select(
        pl.col("user", "item").cast(pl.Int32),
        "ts",
        "seq",
        (pl.col("rating").fill_null(0) > 0).alias("rated"),
    ).join(members.lazy(), on=["user", "item"], how="inner")
    order = ["ts", "seq"] if track == "goodreads" else ["seq", "ts"]
    groups = (
        events.sort(["row", "item", "rated", *order])
        .unique(["row", "item"], keep="last")
        .sort(["row", *order, "item"])
        .group_by("row", maintain_order=True)
        .agg(pl.col("item"))
        .collect(engine="streaming")
    )
    result: list[list[int]] = [[] for _ in users]
    for index, items in groups.iter_rows():
        result[index] = items
    return result


def sequences_for(
    split: Split, part: str, split_dir: str | Path | None, track: str
) -> list[list[int]]:
    if part not in {"train", "val", "test"}:
        raise ValueError("part must be train, val or test")
    directory = _directory(track, split_dir)
    if getattr(split, "track", track) != track:
        raise ValueError("SASRec split track differs from the requested track")
    users = getattr(split, f"{part}_users")
    matrix = split.train[:len(users)] if part == "train" else getattr(split, f"{part}_foldin")
    cut = split.t_cut if hasattr(split, "t_cut") else _meta(directory, track)["t_cut"]
    return _ordered(matrix, users, track, directory, cut, training=part == "train")


def fold_in_sequences(split: Split, part: str) -> list[list[int]]:
    if part not in {"val", "test"}:
        raise ValueError("Fold-in sequences require val or test")
    return sequences_for(split, part, None, split.track)


def _train_sequences(
    train: csr_matrix,
    track: str,
    split_dir: str | Path | None,
    train_user_rows: int | None,
    train_rows: Any,
) -> list[list[int]]:
    if split_dir is None:
        count = train.shape[0] if train_user_rows is None else train_user_rows
        if not 0 <= count <= train.shape[0]:
            raise ValueError("train_user_rows is outside the training matrix")
        return _csr_sequences(train[:count], training=True)

    directory = Path(split_dir)
    meta = _meta(directory, track)
    users = np.load(directory / "train_users.npy", allow_pickle=False)
    count = train.shape[0] - meta["basket_rows"]
    if not 0 <= count <= len(users):
        raise ValueError("Training matrix has an unexpected number of user rows")
    if train_user_rows not in (None, count, len(users)):
        raise ValueError("train_user_rows differs from the split")
    if train_rows is not None:
        indices = np.asarray(train_rows)
        if indices.shape != (count,) or indices.dtype.kind not in "iu":
            raise ValueError("train_rows must identify each supplied user row")
        if np.any(indices < 0) or np.any(indices >= len(users)):
            raise ValueError("train_rows contains an index outside the split")
        users = users[indices]
    elif count != len(users):
        rng = np.random.default_rng(20261217)
        indices = np.sort(rng.permutation(len(users))[:count])
        original = load_npz(directory / "train.npz").tocsr()[indices]
        if (original != train[:count]).nnz:
            raise ValueError("Pass train_rows for a custom training subsample")
        users = users[indices]
    return _ordered(train[:count], users, track, directory, meta["t_cut"], training=True)


def gbce_beta(negatives: int, n_items: int, t: float) -> float:
    if negatives < 1 or n_items < 2 or not 0 <= t <= 1:
        raise ValueError("gBCE requires negatives >= 1, n_items >= 2 and t in [0, 1]")
    alpha = negatives / (n_items - 1)
    return (1 - t) + t * alpha


def gbce_loss(positive: Tensor, negative: Tensor, beta: float) -> Tensor:
    pos = F.logsigmoid(positive.float())
    neg = F.logsigmoid(-negative.float()).sum(dim=-1)
    return -(beta * pos + neg).mean()


class _Block(nn.Module):
    def __init__(self, dim: int, heads: int, dropout: float) -> None:
        super().__init__()
        self.heads = heads
        self.dropout = dropout
        self.norm = nn.LayerNorm(dim)
        self.qkv = nn.Linear(dim, 3 * dim)
        self.output = nn.Linear(dim, dim)
        self.drop = nn.Dropout(dropout)
        self.ff = nn.Sequential(
            nn.LayerNorm(dim),
            nn.Linear(dim, 4 * dim),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(4 * dim, dim),
            nn.Dropout(dropout),
        )

    def forward(self, x: Tensor, mask: Tensor) -> Tensor:
        batch, length, dim = x.shape
        qkv = self.qkv(self.norm(x)).reshape(batch, length, 3, self.heads, dim // self.heads)
        q, k, v = qkv.permute(2, 0, 3, 1, 4).unbind(0)
        context = F.scaled_dot_product_attention(
            q, k, v, attn_mask=mask, dropout_p=self.dropout if self.training else 0.0
        )
        x = x + self.drop(self.output(context.transpose(1, 2).reshape(batch, length, dim)))
        return x + self.ff(x)


class _Encoder(nn.Module):
    def __init__(self, n_items: int, dim: int, blocks: int, heads: int, dropout: float) -> None:
        super().__init__()
        if min(dim, blocks, heads) < 1 or dim % heads:
            raise ValueError("Use positive dimensions and blocks, with dim divisible by heads")
        self.items = nn.Embedding(n_items + 1, dim, padding_idx=0)
        self.positions = nn.Embedding(MAX_LENGTH, dim)
        self.targets = nn.Embedding(n_items, dim)
        nn.init.normal_(self.targets.weight, std=dim ** -0.5)
        self.dropout = nn.Dropout(dropout)
        self.blocks = nn.ModuleList(_Block(dim, heads, dropout) for _ in range(blocks))
        self.norm = nn.LayerNorm(dim)
        self.register_buffer("causal", torch.ones(MAX_LENGTH, MAX_LENGTH, dtype=torch.bool).tril())

    def forward(self, tokens: Tensor) -> Tensor:
        length = tokens.shape[1]
        valid = tokens != 0
        positions = (valid.long().cumsum(1) - 1).clamp_min(0)
        x = self.dropout(self.items(tokens) + self.positions(positions))
        mask = self.causal[:length, :length] & valid[:, None, None, :]
        for block in self.blocks:
            x = block(x, mask)
        return self.norm(x).masked_fill(~valid.unsqueeze(-1), 0)


def _tokens(histories: list[list[int]], device: torch.device) -> Tensor:
    width = max(1, min(MAX_LENGTH, max(map(len, histories), default=0)))
    padded = np.zeros((len(histories), width), dtype=np.int64)
    for row, history in enumerate(histories):
        tail = np.asarray(history[-width:], dtype=np.int64)
        padded[row, :tail.size] = tail + 1
    return torch.from_numpy(padded).to(device)


def _sample_negatives(positive: Tensor, pool: Tensor, negatives: int) -> Tensor:
    slots = torch.searchsorted(pool, positive)
    present = pool[slots.clamp_max(len(pool) - 1)] == positive
    shape = (len(positive), negatives)
    draws = torch.randint(len(pool) - 1, shape, device=pool.device)
    ids = draws + (draws >= slots[:, None])
    if not present.all():
        ids[~present] = torch.randint(
            len(pool), (int((~present).sum()), negatives), device=pool.device
        )
    return pool[ids]


@register("sasrec")
class SASRec(BaseRecommender):
    name = "sasrec"
    RESUMABLE = True
    EVALUATION_VERSION = 2

    def __init__(self) -> None:
        self.rows: np.ndarray | None = None
        self.part: str | None = None
        self._sequences: dict[str, list[list[int]]] = {}
        self.track = "goodreads"

    def prepare(
        self, split: Split, part: str, split_dir: str | Path | None = None
    ) -> RowContext:
        if part not in {"val", "test"}:
            raise ValueError("Prepare requires val or test")
        self._sequences[part] = sequences_for(split, part, split_dir, self.track)

        @contextmanager
        def for_rows(rows: np.ndarray) -> Iterator[None]:
            previous = self.part, self.rows
            self.part, self.rows = part, rows
            try:
                yield
            finally:
                self.part, self.rows = previous

        return for_rows

    def fit(
        self,
        train: csr_matrix,
        *,
        track: str = "goodreads",
        split_dir: str | Path | None = None,
        train_user_rows: int | None = None,
        candidates: np.ndarray | None = None,
        n_items: int | None = None,
        dim: int = 128,
        blocks: int = 2,
        heads: int = 2,
        dropout: float = 0.2,
        lr: float = 1e-3,
        negatives: int = 64,
        t: float = 0.75,
        epochs: int = 10,
        batch_size: int = 256,
        seed: int = 0,
        trial: str | int | None = None,
        **_: Any,
    ) -> None:
        self.n_items = train.shape[1] if n_items is None else n_items
        if self.n_items != train.shape[1] or min(batch_size, epochs) < 1:
            raise ValueError("Check catalogue width, batch_size and epochs")
        beta = gbce_beta(negatives, self.n_items, t)
        pool = np.arange(self.n_items) if candidates is None else np.unique(candidates)
        if pool.dtype.kind not in "iu" or pool.size < 2 or pool.min() < 0:
            raise ValueError("SASRec needs at least two distinct candidate item ids")
        if pool.max() >= self.n_items:
            raise ValueError("Candidate outside the catalogue")
        self.track = track
        self.rows = self.part = None
        self._sequences.clear()
        histories = _train_sequences(
            train, track, split_dir, train_user_rows, _.get("train_rows", _.get("train_row_indices"))
        )
        eligible = np.array([i for i, seq in enumerate(histories) if len(seq) >= 2], dtype=int)
        rng = np.random.default_rng(seed)
        n_held = max(1, round(0.05 * len(eligible))) if len(eligible) else 0
        held = rng.choice(eligible, n_held, replace=False)
        holdout = [(histories[i][:-1], histories[i][-1]) for i in held]
        for i in held:
            histories[i] = histories[i][:-1]
        histories = [seq[-MAX_LENGTH:] for seq in histories if len(seq) >= 2]

        settings = [
            self.n_items, dim, blocks, heads, dropout, lr, negatives, t, epochs, batch_size, seed,
        ]
        digest = hashlib.sha256(json.dumps(settings).encode("utf-8"))
        for seq in [pool, held]:
            digest.update(len(seq).to_bytes(8, "little"))
            digest.update(np.asarray(seq, dtype="<i8").tobytes())
        for collection in (histories, [seq + [target] for seq, target in holdout]):
            digest.update(len(collection).to_bytes(8, "little"))
            for seq in collection:
                digest.update(len(seq).to_bytes(8, "little"))
                digest.update(np.asarray(seq, dtype="<i8").tobytes())
        signature = digest.hexdigest()
        label = signature if trial is None else str(trial)
        if any(c in f"{track}-{label}" for c in "/\\\0"):
            raise ValueError("Track and trial must be file name components")
        directory = paths.ART / f"sasrec-{track}-{label}"
        directory.mkdir(parents=True, exist_ok=True)
        checkpoint = directory / "epoch.pt"

        torch.manual_seed(seed)
        self.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self.net = _Encoder(self.n_items, dim, blocks, heads, dropout).to(self.device)
        scaler = torch.amp.GradScaler("cuda", enabled=self.device.type == "cuda")
        optimizer = torch.optim.AdamW(self.net.parameters(), lr=lr)
        pool_tensor = torch.as_tensor(pool, dtype=torch.long, device=self.device)
        best = -math.inf
        best_state = None
        stale = 0
        first_epoch = 0
        if checkpoint.exists():
            state = torch.load(checkpoint, map_location="cpu", weights_only=True)
            if state["signature"] != signature or state["device"] != self.device.type:
                raise ValueError(f"Incompatible SASRec checkpoint in {directory}")
            self.net.load_state_dict(state["model"])
            optimizer.load_state_dict(state["optimizer"])
            scaler.load_state_dict(state["scaler"])
            rng.bit_generator.state = json.loads(state["numpy_rng"])
            torch.set_rng_state(state["torch_rng"])
            if self.device.type == "cuda":
                torch.cuda.set_rng_state(state["cuda_rng"], self.device)
            best = state["best"]
            best_state = state["best_model"]
            stale = state["stale"]
            first_epoch = state["epoch"]
            del state
        for epoch in range(first_epoch, min(epochs, 10)):
            if stale >= 2:
                break
            self.net.train()
            order = rng.permutation(len(histories))
            for start in range(0, len(order), batch_size):
                batch = [histories[i] for i in order[start:start + batch_size]]
                longest = max(map(len, batch)) - 1
                positions = sum(len(seq) - 1 for seq in batch)
                budget = MICRO_ELEMENTS.get(self.device.type, MICRO_ELEMENTS["cpu"])
                micro = max(1, budget // (longest * negatives * dim))
                optimizer.zero_grad(set_to_none=True)
                for offset in range(0, len(batch), micro):
                    tokens = _tokens(batch[offset:offset + micro], self.device)
                    valid = tokens[:, 1:] != 0
                    pos = tokens[:, 1:][valid] - 1
                    neg = _sample_negatives(pos, pool_tensor, negatives)
                    with self._autocast():
                        states = self.net(tokens[:, :-1])[valid]
                        pos_scores = (states * self.net.targets(pos)).sum(-1)
                        neg_scores = torch.bmm(
                            self.net.targets(neg), states.unsqueeze(2)
                        ).squeeze(2)
                        loss = gbce_loss(pos_scores, neg_scores, beta)
                    scaler.scale(loss * (pos.numel() / positions)).backward()
                scaler.step(optimizer)
                scaler.update()
            self.net.eval()
            if holdout:
                metric = self._held_ndcg(holdout, pool)
                if metric > best:
                    best = metric
                    stale = 0
                    best_state = {
                        k: v.detach().to("cpu", copy=True) for k, v in self.net.state_dict().items()
                    }
                else:
                    stale += 1
            staged = directory / "epoch.tmp"
            torch.save({
                "signature": signature, "device": self.device.type, "epoch": epoch + 1,
                "model": self.net.state_dict(), "optimizer": optimizer.state_dict(),
                "scaler": scaler.state_dict(), "best_model": best_state, "best": best,
                "stale": stale, "numpy_rng": json.dumps(rng.bit_generator.state),
                "torch_rng": torch.get_rng_state(),
                "cuda_rng": torch.cuda.get_rng_state() if self.device.type == "cuda" else None,
            }, staged)
            staged.replace(checkpoint)
        if best_state is not None:
            self.net.load_state_dict(best_state)
        self.net.eval()
        if trial is None:
            checkpoint.unlink()
            directory.rmdir()

    def _autocast(self) -> torch.amp.autocast:
        return torch.amp.autocast(
            self.device.type, dtype=torch.float16, enabled=self.device.type == "cuda"
        )

    @torch.inference_mode()
    def _score_block(self, histories: list[list[int]], out: np.ndarray) -> None:
        tokens = _tokens(histories, self.device)
        last = ((tokens != 0).sum(1) - 1).clamp_min(0)
        rows = torch.arange(tokens.shape[0], device=self.device)
        with self._autocast():
            states = self.net(tokens)[rows, last]
            for start in range(0, self.n_items, SCORE_ITEMS):
                block = slice(start, start + SCORE_ITEMS)
                scores = states @ self.net.targets.weight[block].T
                out[:, block] = scores.float().cpu().numpy()

    def _held_ndcg(self, holdout: list[tuple[list[int], int]], pool: np.ndarray) -> float:
        total = 0.0
        for start in range(0, len(holdout), SCORE_ROWS):
            block = holdout[start:start + SCORE_ROWS]
            scores = np.empty((len(block), self.n_items), dtype=np.float32)
            self._score_block([history for history, _ in block], scores)
            for row, (history, target) in zip(scores, block, strict=True):
                row[history] = -np.inf
                value = row[target]
                index = np.searchsorted(pool, target)
                if index == len(pool) or pool[index] != target or not np.isfinite(value):
                    continue
                values = row[pool]
                rank = 1 + np.count_nonzero(values > value)
                rank += np.count_nonzero(values[:index] == value)
                if rank <= 20:
                    total += 1 / math.log2(rank + 1)
        return total / len(holdout)

    def scores(self, foldin: csr_matrix) -> np.ndarray:
        if not hasattr(self, "net"):
            raise RuntimeError("Fit SASRec before scoring")
        if foldin.shape[1] != self.n_items:
            raise ValueError("Fold-in width differs from the fitted catalogue")
        if self.rows is None or self.part not in self._sequences:
            histories = _csr_sequences(foldin, training=False)
        else:
            rows = np.asarray(self.rows)
            cached = self._sequences[self.part]
            if rows.shape != (foldin.shape[0],) or rows.dtype.kind not in "iu":
                raise ValueError("rows must contain one integer split row per fold-in row")
            if np.any(rows < 0) or np.any(rows >= len(cached)):
                raise ValueError("Row outside the prepared evaluation part")
            histories = [cached[i] for i in rows]
        output = np.empty(foldin.shape, dtype=np.float32)
        for start in range(0, len(histories), SCORE_ROWS):
            block = slice(start, start + SCORE_ROWS)
            self._score_block(histories[block], output[block])
        return output

    def topk(
        self, foldin: csr_matrix, k: int, candidates: np.ndarray | None = None
    ) -> np.ndarray:
        rows = self.rows
        if rows is not None and len(rows) != foldin.shape[0]:
            raise ValueError("rows and fold-in must have the same batch size")
        result = np.empty((foldin.shape[0], k), dtype=np.int32)
        try:
            for start in range(0, foldin.shape[0], SCORE_ROWS):
                block = slice(start, start + SCORE_ROWS)
                self.rows = None if rows is None else rows[block]
                result[block] = super().topk(foldin[block], k, candidates)
        finally:
            self.rows = rows
        return result
