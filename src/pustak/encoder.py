"""Train and compare catalogue text encoders on a frozen split."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import shutil
import tempfile
import tomllib
from collections.abc import Callable, Mapping, Sequence
from dataclasses import asdict, dataclass, fields, replace
from itertools import product
from pathlib import Path
from time import perf_counter
from typing import Any

import numpy as np
import polars as pl
from scipy import sparse

from pustak import paths
from pustak.evaluate import evaluate, item_popularity
from pustak.models.base import binarize
from pustak.models.textknn import TextKNN
from pustak.runs import iter_runs, start_run
from pustak.splits import Split, split_sha256
from pustak.text import work_text
from pustak.tune import (
    SAMPLE_SEED,
    _load_validation_split,
    train_user_subsample,
    val_subsample_rows,
)

BASES = {
    "bekko": "hotchpotch/bekko-embedding-v1-a8m",
    "granite": "ibm-granite/granite-embedding-97m-multilingual-r2",
}
TRACKS = ("open", "goodreads")
PAIR_SCHEMA = {"anchor": pl.Int32, "positive": pl.Int32, "weight": pl.Float32}
GRID_NAMES = ("lr", "pairs_per_user", "epochs", "max_seq_length")
TRIAL_PAIR_LIMIT = int(os.environ.get("PUSTAK_TRIAL_PAIRS", "1000000"))


@dataclass(frozen=True)
class EncoderConfig:
    base: str = "bekko"
    max_pairs_per_user: int = 32
    max_pairs: int | None = None
    epochs: int = 2
    lr: float = 2e-5
    max_seq_length: int = 256
    batch_size: int = 128
    hard_negatives: bool = False
    max_shared_readers: int = 2
    seed: int = SAMPLE_SEED

    def __post_init__(self) -> None:
        if self.max_pairs_per_user < 0 or (self.max_pairs is not None and self.max_pairs < 0):
            raise ValueError("Pair limits must be nonnegative")
        if min(self.epochs, self.batch_size, self.max_seq_length) < 1:
            raise ValueError("Epoch count, batch size and text length must be positive")
        if self.lr <= 0 or not math.isfinite(self.lr):
            raise ValueError("Learning rate must be finite and positive")
        if self.max_shared_readers < 0:
            raise ValueError("The shared reader threshold must be nonnegative")


def _config(cfg: Any) -> EncoderConfig:
    if isinstance(cfg, EncoderConfig):
        return cfg
    names = [f.name for f in fields(EncoderConfig)]
    if isinstance(cfg, Mapping):
        return EncoderConfig(**cfg)
    return EncoderConfig(**{key: getattr(cfg, key) for key in names if hasattr(cfg, key)})


class _TrainingPairs(pl.DataFrame):
    """Keep the source user rows available for counting shared readers during mining."""

    source: Split


def _sample_row(
    ids: np.ndarray, inverse_sqrt: np.ndarray, cap: int, rng: np.random.Generator
) -> tuple[np.ndarray, np.ndarray]:
    size = len(ids)
    count = size * (size - 1) // 2
    if count <= max(4 * cap, 256):
        left, right = np.triu_indices(size, 1)
        if count > cap:
            mass = inverse_sqrt[ids[left]] * inverse_sqrt[ids[right]]
            keep = rng.choice(count, cap, replace=False, p=mass / mass.sum())
            left, right = left[keep], right[keep]
        return ids[left], ids[right]

    mass = inverse_sqrt[ids]
    cdf = np.cumsum(mass)
    selected: dict[tuple[int, int], None] = {}
    while len(selected) < cap:
        draws = rng.random((2 * (cap - len(selected)), 2)) * cdf[-1]
        for a, b in np.searchsorted(cdf, draws):
            if a != b:
                selected[min(a, b), max(a, b)] = None
                if len(selected) == cap:
                    break
    left, right = np.asarray(list(selected)).T
    return ids[left], ids[right]


def make_pairs(
    split: Split, baskets: pl.DataFrame | None, cfg: EncoderConfig
) -> pl.DataFrame:
    """Sample from train rows. The frozen split already includes the eligible baskets."""
    cfg = _config(cfg)
    train = split.train
    n = train.shape[1]
    pop = item_popularity(split)
    inverse_sqrt = 1 / np.sqrt(np.maximum(1, pop).astype(np.float64))
    warm = np.ones(n, dtype=bool)
    warm[split.cold_items] = False
    rng = np.random.default_rng(cfg.seed)
    blocks = []
    pending = []
    if cfg.max_pairs_per_user and cfg.max_pairs != 0:
        for row in range(train.shape[0]):
            span = slice(train.indptr[row], train.indptr[row + 1])
            ids = train.indices[span]
            values = train.data[span]
            positive = values >= 4 if row < split.train_user_rows else values > 0
            ids = ids[positive & warm[ids]]
            if not train.has_canonical_format:
                ids = np.unique(ids)
            if ids.size < 2:
                continue
            a, b = _sample_row(ids, inverse_sqrt, cfg.max_pairs_per_user, rng)
            keys = np.minimum(a, b).astype(np.int64) * n + np.maximum(a, b)
            pending.append(keys)
            if len(pending) >= 8192:
                blocks.append(np.unique(np.concatenate(pending)))
                pending.clear()
    if pending:
        blocks.append(np.unique(np.concatenate(pending)))
    keys = np.unique(np.concatenate(blocks)) if blocks else np.empty(0, np.int64)
    if cfg.max_pairs is not None and keys.size > cfg.max_pairs:
        keys = np.sort(rng.choice(keys, cfg.max_pairs, replace=False))
    a, b = np.divmod(keys, max(1, n))
    pairs = _TrainingPairs(
        {"anchor": a, "positive": b, "weight": inverse_sqrt[a] * inverse_sqrt[b]},
        schema=PAIR_SCHEMA,
    )
    pairs.source = split
    return pairs


def _catalogue(cat: pl.DataFrame) -> pl.DataFrame:
    ordered = cat.sort("id")
    if not np.array_equal(ordered["id"].to_numpy(), np.arange(ordered.height)):
        raise ValueError("Catalogue ids must cover 0 through N-1")
    return ordered


def _load_model(base: str | Path) -> Any:
    import torch
    from sentence_transformers import SentenceTransformer

    return SentenceTransformer(
        BASES.get(str(base), str(base)),
        device="cuda" if torch.cuda.is_available() else "cpu",
        trust_remote_code=True,
        model_kwargs={"torch_dtype": torch.float32},
    )


def _encode(model: Any, texts: list[str], dim: int | None, batch: int) -> np.ndarray:
    width = int(model.get_sentence_embedding_dimension())
    dim = width if dim is None else dim
    if not 1 <= dim <= width or batch < 1:
        raise ValueError("Invalid embedding dimension or batch size")
    if not texts:
        return np.empty((0, dim), dtype=np.float32)
    import contextlib

    import torch

    on_cuda = str(getattr(model, "device", "cpu")).startswith("cuda")
    context = torch.autocast("cuda", dtype=torch.float16) if on_cuda else contextlib.nullcontext()
    with context, torch.inference_mode():
        vectors = model.encode(
            texts, batch_size=batch, convert_to_numpy=True, show_progress_bar=False
        )
    vectors = np.ascontiguousarray(vectors[:, :dim], dtype=np.float32)
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    return np.divide(vectors, norms, out=np.zeros_like(vectors), where=norms > 0)


def embed(
    model_dir_or_name: Path | str,
    cat: pl.DataFrame,
    dim: int | None,
    batch: int = 256,
    max_seq_length: int = 256,
) -> np.ndarray:
    if max_seq_length < 1:
        raise ValueError("max_seq_length must be positive")
    model = _load_model(model_dir_or_name)
    model.max_seq_length = max_seq_length
    texts = [work_text(row) for row in _catalogue(cat).iter_rows(named=True)]
    return _encode(model, texts, dim, batch)


def quantize_int8(v: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    v = np.asarray(v, dtype=np.float32)
    if v.ndim != 2 or not v.shape[1] or not np.isfinite(v).all():
        raise ValueError("Expected a finite matrix with at least one column")
    scale = np.max(np.abs(v), axis=1) / 127
    units = np.divide(v, scale[:, None], out=np.zeros_like(v), where=scale[:, None] > 0)
    return np.rint(units).clip(-127, 127).astype(np.int8), scale.astype(np.float16)


def dequantize(v: np.ndarray, scale: np.ndarray) -> np.ndarray:
    v = np.asarray(v)
    scale = np.asarray(scale, dtype=np.float32)
    if v.ndim != 2 or scale.shape != (len(v),):
        raise ValueError("Expected one scale per vector")
    return v.astype(np.float32) * scale[:, None]


def mine_hard_negatives(
    model: Any,
    pairs: pl.DataFrame,
    cat: pl.DataFrame,
    k: int = 10,
    exclude_same_author: bool = True,
    *,
    split: Split | None = None,
    max_shared_readers: int = 2,
) -> pl.DataFrame:
    """Return up to k eligible neighbours per anchor, in descending cosine order.

    Supply split explicitly if the pair frame has been reloaded or transformed.
    Deduplicated pair ids alone do not contain reader counts.
    """
    schema = {"anchor": pl.Int32, "negative": pl.Int32}
    if k < 0 or max_shared_readers < 0:
        raise ValueError("Mining limits must be nonnegative")
    if not k or pairs.is_empty():
        return pl.DataFrame(schema=schema)
    if split is None:
        split = getattr(pairs, "source", None)
    if split is None:
        raise ValueError("Mining needs the train split that produced the pairs")
    cat = _catalogue(cat)
    if cat.height != split.train.shape[1]:
        raise ValueError("Catalogue and training matrix have different item counts")
    users = binarize(split.train[:split.train_user_rows], 4).astype(np.int32)
    readers = users.T.tocsr()
    ids = np.setdiff1d(np.unique(split.train.indices), split.cold_items)
    a = pairs["anchor"].to_numpy()
    b = pairs["positive"].to_numpy()
    if not (np.isin(a, ids).all() and np.isin(b, ids).all()):
        raise ValueError("Pair endpoints must be warm training items")
    links = sparse.csr_matrix(
        (np.ones(2 * len(a), bool), (np.r_[a, b], np.r_[b, a])),
        shape=(cat.height, cat.height),
    )
    authors = [set(filter(None, keys or ())) for keys in cat["author_keys"].to_list()]
    series = [(value or "").strip().casefold() for value in cat["series"].to_list()]
    texts = [work_text(row) for row in cat[ids.tolist()].iter_rows(named=True)]
    vectors = _encode(model, texts, None, 256)
    anchors = np.unique(a)
    positions = np.full(cat.height, -1, np.int32)
    positions[ids] = np.arange(len(ids), dtype=np.int32)
    results = []
    warm_users = users[:, ids]
    for start in range(0, len(anchors), 64):
        block = anchors[start:start + 64]
        scores = vectors[positions[block]] @ vectors.T
        counts = (readers[block] @ warm_users).tocsr()
        for j, anchor in enumerate(block):
            span = slice(counts.indptr[j], counts.indptr[j + 1])
            shared = counts.indices[span][counts.data[span] > max_shared_readers]
            row = scores[j]
            row[shared] = -np.inf
            row[positions[anchor]] = -np.inf
            neighbours = links.indices[links.indptr[anchor]:links.indptr[anchor + 1]]
            row[positions[neighbours]] = -np.inf
            width = min(len(ids), max(32, 2 * k))
            while True:
                cutoff = np.partition(row, len(row) - width)[len(row) - width]
                choices = np.flatnonzero((row >= cutoff) & np.isfinite(row))
                order = choices[np.argsort(-row[choices], kind="stable")]
                selected = []
                for pos in order:
                    candidate = ids[pos]
                    if exclude_same_author and not authors[anchor].isdisjoint(authors[candidate]):
                        continue
                    if series[anchor] and series[anchor] == series[candidate]:
                        continue
                    selected.append((anchor, candidate))
                    if len(selected) == k:
                        break
                if len(selected) == k or width == len(ids) or not np.isfinite(cutoff):
                    break
                width = min(len(ids), 2 * width)
            results.extend(selected)
    return pl.DataFrame(results, schema=schema, orient="row")


# The trainer writes trainer_state.json last, after the weights, optimizer and scheduler.
CHECKPOINT_FILES = ("trainer_state.json",)


def complete_checkpoint(scratch: Path) -> str | None:
    """Return the newest checkpoint that has every file a resume needs; remove partial ones.

    A host can be lost, or a copy can be taken, while the trainer writes a checkpoint.
    """
    found = []
    for path in scratch.glob("checkpoint-*"):
        step = path.name.removeprefix("checkpoint-")
        if path.is_dir() and step.isdigit():
            found.append((int(step), path))
    for _, path in sorted(found, reverse=True):
        if all((path / name).is_file() for name in CHECKPOINT_FILES):
            return str(path)
        shutil.rmtree(path, ignore_errors=True)
    return None


def _train_epochs(
    model: Any,
    frame: pl.DataFrame,
    texts: list[str],
    cfg: EncoderConfig,
    epochs: int,
    scratch: Path,
    seed: int,
    checkpoint_every: int,
) -> None:
    import torch
    from datasets import Dataset
    from sentence_transformers import (
        SentenceTransformerTrainer,
        SentenceTransformerTrainingArguments,
        losses,
    )
    from sentence_transformers.training_args import BatchSamplers

    scratch.mkdir(parents=True, exist_ok=True)
    checkpoint = complete_checkpoint(scratch)
    columns = [key for key in ("anchor", "positive", "negative") if key in frame.columns]
    dataset = Dataset.from_dict({key: frame[key].to_numpy() for key in columns})

    def lookup(batch: dict) -> dict:
        return {key: [texts[item] for item in batch[key]] for key in columns}

    dataset = dataset.with_transform(lookup)
    width = int(model.get_sentence_embedding_dimension())
    dims = [width, *(d for d in (384, 256, 128, 64) if d < width)]
    ranking = losses.CachedMultipleNegativesRankingLoss(model, mini_batch_size=64)
    loss = losses.MatryoshkaLoss(model, ranking, matryoshka_dims=dims)
    cuda = torch.cuda.is_available()
    native_bf16 = cuda and torch.cuda.get_device_capability()[0] >= 8
    args = SentenceTransformerTrainingArguments(
        output_dir=str(scratch),
        num_train_epochs=epochs,
        learning_rate=cfg.lr,
        optim="adamw_torch",
        per_device_train_batch_size=cfg.batch_size,
        batch_sampler=BatchSamplers.NO_DUPLICATES,
        bf16=native_bf16,
        fp16=cuda and not native_bf16,
        use_cpu=not cuda,
        seed=seed,
        data_seed=seed,
        remove_unused_columns=False,
        save_strategy="steps",
        save_steps=checkpoint_every,
        save_total_limit=1,
        report_to=[],
    )
    trainer = SentenceTransformerTrainer(model=model, args=args, train_dataset=dataset, loss=loss)
    trainer.train(resume_from_checkpoint=checkpoint)


def _save_model(model: Any, out: Path) -> None:
    with tempfile.TemporaryDirectory(dir=out.parent) as directory:
        scratch = Path(directory)
        stage = scratch / "model"
        model.save_pretrained(str(stage), safe_serialization=True, create_model_card=False)
        previous = scratch / "previous"
        if out.exists():
            out.rename(previous)
        try:
            stage.rename(out)
        except BaseException:
            if previous.exists():
                previous.rename(out)
            raise


def train_encoder(
    base: str, pairs: pl.DataFrame, cat: pl.DataFrame, cfg: EncoderConfig, out: Path,
    *, checkpoint_every: int = 300, split_hash: str | None = None,
) -> Path:
    from transformers import set_seed

    cfg = _config(cfg)
    if checkpoint_every < 1:
        raise ValueError("checkpoint_every must be positive")
    if pairs.is_empty():
        raise ValueError("Training needs at least one positive pair")
    set_seed(cfg.seed)
    cat = _catalogue(cat)
    texts = [work_text(row) for row in cat.iter_rows(named=True)]
    for key in ("anchor", "positive"):
        if pairs[key].min() < 0 or pairs[key].max() >= len(texts):
            raise ValueError(f"{key} contains an id outside the catalogue")

    out = Path(out)
    scratch = out.with_name(out.name + "-ckpt")
    scratch.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    for key in ("anchor", "positive", "negative"):
        if key in pairs.columns:
            digest.update(pairs[key].to_numpy().astype("<i8", copy=False).tobytes())
    for text in texts:
        encoded = text.encode("utf-8")
        digest.update(len(encoded).to_bytes(8, "little"))
        digest.update(encoded)
    signature = asdict(cfg) | {
        "source": str(base), "split": split_hash, "inputs": digest.hexdigest(),
    }
    identity = scratch / "training.json"
    if identity.exists():
        if json.loads(identity.read_text(encoding="utf-8")) != signature:
            raise ValueError(f"Training inputs differ from the checkpoint in {scratch}")
    else:
        staged = scratch / "training.tmp"
        staged.write_text(json.dumps(signature), encoding="utf-8")
        staged.replace(identity)

    mine = cfg.hard_negatives and cfg.epochs > 1
    warm = scratch / "warm-model"
    model = _load_model(warm if mine and warm.is_dir() else base)
    model.max_seq_length = cfg.max_seq_length
    if not mine or not warm.is_dir():
        _train_epochs(
            model, pairs, texts, cfg, 1 if mine else cfg.epochs, scratch, cfg.seed,
            checkpoint_every,
        )
        if mine:
            _save_model(model, warm)
    if mine:
        mined = scratch / "mined.parquet"
        if mined.exists():
            later = pl.read_parquet(mined)
        else:
            neighbours = mine_hard_negatives(
                model, pairs, cat, max_shared_readers=cfg.max_shared_readers
            )
            later = pairs
            if neighbours.height:
                grouped = neighbours.group_by("anchor", maintain_order=True).agg("negative")
                later = (
                    pairs.join(grouped, on="anchor", how="inner", maintain_order="left")
                    .with_columns(
                        pl.col("negative").list.get(
                            (pl.col("positive").cum_count().over("anchor") - 1)
                            % pl.col("negative").list.len()
                        )
                    )
                )
            staged = scratch / "mined.tmp"
            later.write_parquet(staged)
            staged.replace(mined)
        _train_epochs(
            model, later, texts, cfg, cfg.epochs - 1, scratch / "with-negatives",
            cfg.seed + 1, checkpoint_every,
        )
    _save_model(model, out)
    shutil.rmtree(scratch)
    return out


def _settings(track: str) -> tuple[EncoderConfig, dict]:
    if track not in TRACKS:
        raise ValueError(f"Unknown track {track!r}")
    with (paths.CONFIG / f"encoder-{track}.toml").open("rb") as stream:
        settings = tomllib.load(stream)
    grid = settings.pop("grid", {})
    return EncoderConfig(**settings), grid


def _trial(
    cat: pl.DataFrame,
    split: Split,
    pairs: pl.DataFrame,
    cfg: EncoderConfig,
    rows: np.ndarray | None,
    directory: Path,
    checkpoint_every: int,
) -> dict:
    model_dir = directory / "encoder"
    if not model_dir.is_dir():
        train_encoder(cfg.base, pairs, cat, cfg, model_dir, checkpoint_every=checkpoint_every)
    vectors = embed(model_dir, cat, None, max_seq_length=cfg.max_seq_length)
    knn = TextKNN(vectors)
    knn.fit(split.train)
    pop = item_popularity(split)
    common = dict(users=rows, batch=128, pop=pop)
    overall = evaluate(knn, split, "val", ks=(20,), **common)
    cold = evaluate(knn, split, "val", ks=(50,), subset="cold_items", **common)
    if not overall.metrics["n_users"]:
        raise ValueError("Encoder selection requires validation users with holdout items")
    return {
        "ndcg@20": overall.metrics["ndcg@20"],
        "cold_recall@50": cold.metrics["recall@50"],
        "val_users": overall.metrics["n_users"],
        "cold_val_users": cold.metrics["n_users"],
    }


def _best_base(track: str, default: str) -> str:
    records = [
        run for run in iter_runs()
        if run["kind"] == "encoder-bakeoff" and run["track"] == track
        and run["metrics"].get("winner") in BASES and "error" not in run
    ]
    if records:
        return max(records, key=lambda run: run["finished"])["metrics"]["winner"]
    return default


def _trial_record(
    kind: str, track: str, sha: str, config: dict, seeds: dict,
    measure: Callable[[Path], dict],
) -> dict:
    key = json.dumps([kind, track, sha, config, seeds], sort_keys=True).encode("utf-8")
    directory = paths.ART / f"{kind}-{track}-{hashlib.sha256(key).hexdigest()}"
    for record in iter_runs():
        if (
            record["kind"] == kind and record["track"] == track
            and record["model"] == "textknn-finetuned" and record["split_sha256"] == sha
            and record["config"] == config and record["seeds"] == seeds
            and record.get("finished") and "error" not in record
        ):
            if directory.exists():
                shutil.rmtree(directory)
            return record["metrics"]
    with start_run(
        kind, track, "textknn-finetuned", "candidate", config, split_sha256=sha, seeds=seeds,
    ) as run:
        values = measure(directory)
        run.log(**values)
    if directory.exists():
        shutil.rmtree(directory)
    return values


def bake_off(
    track: str, max_pairs: int = TRIAL_PAIR_LIMIT, *, checkpoint_every: int = 300,
) -> str:
    cfg, _ = _settings(track)
    cfg = replace(cfg, max_pairs=max_pairs, epochs=1, hard_negatives=False)
    directory = paths.PROC / f"split-{track}"
    sha = split_sha256(directory)
    split = _load_validation_split(directory, track)
    cat = pl.read_parquet(paths.PROC / "catalogue.parquet")
    pairs = make_pairs(split, None, cfg)
    config = asdict(cfg) | {"part": "val", "bases": list(BASES), "pairs": pairs.height}
    seeds = {"training": cfg.seed}
    results = []
    for base in BASES:
        trial_cfg = replace(cfg, base=base)
        values = _trial_record(
            "encoder-bakeoff-trial", track, sha, config | {"base": base}, seeds,
            lambda work, c=trial_cfg: _trial(cat, split, pairs, c, None, work, checkpoint_every),
        )
        results.append({"base": base, **values})
    best = max(results, key=lambda row: (row["ndcg@20"], row["cold_recall@50"]))
    with start_run(
        "encoder-bakeoff", track, "textknn-finetuned", "candidate", config,
        split_sha256=sha, seeds=seeds,
    ) as run:
        run.save_table("bases", pl.DataFrame(results))
        run.log(winner=best["base"], results=results)
    return best["base"]


def tune_encoder(
    track: str, grid: Mapping[str, Sequence], *, checkpoint_every: int = 300,
) -> dict:
    cfg, _ = _settings(track)
    cfg = replace(cfg, base=_best_base("open", cfg.base), max_pairs=TRIAL_PAIR_LIMIT)
    unknown = set(grid) - set(GRID_NAMES)
    if unknown:
        raise ValueError(f"Unknown grid parameters {sorted(unknown)}")
    defaults = asdict(cfg) | {"pairs_per_user": cfg.max_pairs_per_user}
    axes = [list(dict.fromkeys(grid.get(key, [defaults[key]]))) for key in GRID_NAMES]
    combinations = list(product(*axes))
    if not combinations:
        raise ValueError("Each grid parameter needs at least one value")
    limit = int(os.environ.get("PUSTAK_ENCODER_TRIALS", "6"))
    if limit < 1:
        raise ValueError("The encoder trial budget must be positive")
    if len(combinations) > limit:
        sample = np.random.default_rng(SAMPLE_SEED).choice(len(combinations), limit, replace=False)
        combinations = [combinations[i] for i in sorted(sample)]

    directory = paths.PROC / f"split-{track}"
    sha = split_sha256(directory)
    split = _load_validation_split(directory, track)
    rows = val_subsample_rows(split)
    train_split = split
    if track == "goodreads":
        train = train_user_subsample(split)
        baskets = split.train.shape[0] - split.train_user_rows
        train_split = replace(split, train=train, train_user_rows=train.shape[0] - baskets)
    cat = pl.read_parquet(paths.PROC / "catalogue.parquet")
    config = asdict(cfg) | {
        "trials": len(combinations), "part": "val", "users": "val-subsample",
        "subsample": 10000, "sampled_val_rows": len(rows),
        "train_user_fraction": 0.2 if track == "goodreads" else 1.0,
        "space": dict(zip(GRID_NAMES, axes, strict=True)),
    }
    seeds = {"training": cfg.seed, "subsample": SAMPLE_SEED}
    records = []
    for number, (lr, cap, epochs, length) in enumerate(combinations):
        params = dict(lr=lr, max_pairs_per_user=cap, epochs=epochs, max_seq_length=length)
        trial_cfg = replace(cfg, **params)

        def measure(work: Path, c: EncoderConfig = trial_cfg) -> dict:
            started = perf_counter()
            pairs = make_pairs(train_split, None, c)
            values = _trial(cat, split, pairs, c, rows, work, checkpoint_every)
            return values | {"pairs": pairs.height, "seconds": perf_counter() - started}

        values = _trial_record(
            "encoder-tune-trial", track, sha, config | {"number": number, "params": params},
            seeds, measure,
        )
        records.append({
            "number": number, "params": json.dumps(params, sort_keys=True),
            "value": values["ndcg@20"], **values,
        })
    best = max(records, key=lambda row: (row["value"], row["cold_recall@50"]))
    best_params = json.loads(best["params"])
    with start_run(
        "tune", track, "textknn-finetuned", "candidate", config, split_sha256=sha, seeds=seeds,
    ) as run:
        run.save_table("trials", pl.DataFrame(records))
        run.log(**{"best_ndcg@20": best["value"], "best_params": best_params})
    return best_params


def cli_train_encoder(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak train-encoder")
    parser.add_argument("--track", choices=TRACKS, required=True)
    parser.add_argument("--base", choices=BASES)
    parser.add_argument("--max-pairs", type=int)
    parser.add_argument("--epochs", type=int)
    parser.add_argument("--lr", type=float)
    parser.add_argument("--pairs-per-user", type=int, dest="max_pairs_per_user")
    parser.add_argument("--checkpoint-every", type=int, default=300)
    parser.add_argument("--max-seq-length", type=int, dest="max_seq_length")
    parser.add_argument(
        "--no-hard-negatives", action="store_const", const=False, dest="hard_negatives",
        help="Skip the hard-negative mining round (for slow devices).",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--bake-off", action="store_true")
    mode.add_argument("--tune", action="store_true")
    args = parser.parse_args(argv)
    if args.checkpoint_every < 1:
        parser.error("--checkpoint-every must be positive")
    cfg, grid = _settings(args.track)
    overrides = {
        key: getattr(args, key)
        for key in (
            "base", "max_pairs", "epochs", "lr", "max_pairs_per_user", "max_seq_length",
            "hard_negatives",
        )
        if getattr(args, key) is not None
    }
    if args.bake_off:
        if overrides.keys() - {"max_pairs"}:
            parser.error("--bake-off compares both bases with the configured short-run settings")
        print(bake_off(
            args.track, overrides.get("max_pairs", TRIAL_PAIR_LIMIT),
            checkpoint_every=args.checkpoint_every,
        ))
        return 0
    if args.tune:
        if overrides:
            parser.error("--tune reads the grid from the track configuration")
        print(json.dumps(
            tune_encoder(args.track, grid, checkpoint_every=args.checkpoint_every), sort_keys=True,
        ))
        return 0

    directory = paths.PROC / f"split-{args.track}"
    sha = split_sha256(directory)
    base = overrides.get("base") or _best_base("open", cfg.base)
    tunes = [
        run for run in iter_runs()
        if run["kind"] == "tune" and run["track"] == args.track
        and run["model"] == "textknn-finetuned" and run["split_sha256"] == sha
        and run["config"].get("part") == "val" and run["config"].get("base") == base
        and "best_params" in run["metrics"] and "error" not in run
    ]
    if tunes:
        cfg = replace(cfg, **max(tunes, key=lambda r: r["finished"])["metrics"]["best_params"])
    cfg = replace(cfg, **({"base": base} | overrides))
    split = _load_validation_split(directory, args.track)
    pairs = make_pairs(split, None, cfg)
    cat = pl.read_parquet(paths.PROC / "catalogue.parquet")
    out = paths.ART / f"encoder-{args.track}"
    with start_run(
        "train-encoder", args.track, "textknn-finetuned", "candidate", asdict(cfg),
        split_sha256=sha, seeds={"training": cfg.seed},
    ) as run:
        train_encoder(
            cfg.base, pairs, cat, cfg, out, checkpoint_every=args.checkpoint_every, split_hash=sha,
        )
        run.log(pairs=pairs.height)
    print(out)
    return 0


def cli_embed(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak embed")
    parser.add_argument("--track", choices=TRACKS, required=True)
    parser.add_argument("--model", choices=("base", "finetuned"), required=True)
    parser.add_argument("--base", choices=BASES)
    args = parser.parse_args(argv)
    cfg, _ = _settings(args.track)
    cat = _catalogue(pl.read_parquet(paths.PROC / "catalogue.parquet"))
    if args.model == "base":
        base = args.base or _best_base("open", cfg.base)
        vectors = embed(base, cat, None, max_seq_length=cfg.max_seq_length)
        source = BASES[base]
    else:
        if args.base:
            parser.error("--base applies to --model base")
        source = f"encoder-{args.track}"
        model = _load_model(paths.ART / source)
        vectors = _encode(model, [work_text(r) for r in cat.iter_rows(named=True)], None, 256)
    out = paths.ART / "vectors" / f"{args.track}-{args.model}.npy"
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as scratch:
        staged = Path(scratch) / out.name
        np.save(staged, vectors, allow_pickle=False)
        staged.replace(out)
    with start_run(
        "embed", args.track, f"textknn-{args.model}",
        "baseline" if args.model == "base" else "candidate", {"source": source},
    ) as run:
        run.log(items=len(vectors), dimension=vectors.shape[1])
    print(out)
    return 0
