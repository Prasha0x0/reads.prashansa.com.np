from __future__ import annotations

import argparse
import json
import tomllib
from collections.abc import Iterable
from contextlib import nullcontext
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import numpy as np
import polars as pl

from pustak import metrics, paths
from pustak.models import get_model
from pustak.models.base import Recommender
from pustak.runs import Role, start_run
from pustak.splits import Split, load_split


@dataclass
class EvalResult:
    per_user: pl.DataFrame
    metrics: dict


def fit_context(split: Split, track: str, split_dir: Path | str) -> dict:
    return {
        "track": track,
        "train_user_rows": split.train_user_rows,
        "candidates": split.candidates,
        "n_items": split.n_items,
        "split_dir": str(split_dir),
    }


def item_popularity(split: Split) -> np.ndarray:
    from pustak.models.toppop import positive_counts

    return positive_counts(split.train)


def evaluate(
    model: Recommender,
    split: Split,
    part: Literal["val", "test"],
    *,
    ks: Iterable[int] = (20, 50),
    subset: str = "all",
    pop: np.ndarray | None = None,
    vecs_ref: np.ndarray | None = None,
    batch: int = 2048,
    users: np.ndarray | None = None,
    split_dir: Path | str | None = None,
) -> EvalResult:
    if part not in ("val", "test") or subset not in ("all", "cold_items"):
        raise ValueError("unknown evaluation part or subset")
    ks = tuple(dict.fromkeys(ks))
    if not ks or min(ks) < 1 or batch < 1:
        raise ValueError("cutoffs and batch size must be positive")
    foldin = getattr(split, f"{part}_foldin")
    holdout = getattr(split, f"{part}_holdout")
    user_ids = getattr(split, f"{part}_users")
    n_items = split.train.shape[1]
    if subset == "cold_items":
        cold = np.zeros(n_items, dtype=bool)
        cold[split.cold_items] = True
        holdout = holdout.copy()
        holdout.data[~cold[holdout.indices]] = 0
        holdout.eliminate_zeros()
    elif np.any(holdout.data == 0):
        holdout = holdout.copy()
        holdout.eliminate_zeros()
    n_rel = np.diff(holdout.indptr)
    if users is None:
        rows = np.arange(holdout.shape[0], dtype=np.int32)
    else:
        rows = np.asarray(users)
        if rows.ndim != 1 or (rows.size and rows.dtype.kind not in "iu"):
            raise ValueError("users must contain integer row indices")
        if np.any(rows < 0) or np.any(rows >= n_rel.size):
            raise ValueError("user row outside evaluation part")
        rows = rows.astype(np.int32)
    rows = rows[n_rel[rows] > 0]
    cutoff = max(ks)
    picks = np.empty((rows.size, cutoff), dtype=np.int32)
    scores = {
        f"{metric}@{k}": np.empty(rows.size, dtype=np.float32)
        for metric in ("recall", "ndcg")
        for k in ks
    }
    diversity_sum = 0.0
    prepare = getattr(model, "prepare", None)
    for_rows = prepare(split, part, split_dir) if rows.size and prepare is not None else nullcontext
    for start in range(0, rows.size, batch):
        section = slice(start, min(start + batch, rows.size))
        selected = rows[section]
        with for_rows(selected):
            ranked = model.topk(foldin[selected], cutoff, candidates=split.candidates)
        picks[section] = ranked
        accuracy = metrics.batch_recall_ndcg(ranked, holdout[selected], ks)
        for key, values in accuracy.items():
            scores[key][section] = values
        if vecs_ref is not None:
            diversity_sum += selected.size * metrics.ild(ranked, vecs_ref)
    frame = pl.DataFrame({
        "row": rows,
        "user": user_ids[rows].astype(np.int32, copy=False),
        "n_holdout": n_rel[rows].astype(np.int32, copy=False),
        **scores,
    })
    aggregate = {
        key: float(values.mean(dtype=np.float64)) if rows.size else 0.0
        for key, values in scores.items()
    }
    popularity = item_popularity(split) if pop is None else np.asarray(pop)
    if popularity.shape != (n_items,):
        raise ValueError("pop must contain one count per catalogue item")
    aggregate.update({
        "n_users": int(rows.size),
        f"coverage@{cutoff}": metrics.coverage(picks, n_items),
        f"gini@{cutoff}": metrics.gini(picks, n_items),
        f"avg_pop@{cutoff}": metrics.avg_popularity(picks, popularity),
        f"long_tail@{cutoff}": metrics.long_tail_share(picks, popularity),
        f"novelty@{cutoff}": metrics.novelty(
            picks, popularity, n_users=max(1, split.train.shape[0])
        ),
    })
    if vecs_ref is not None:
        aggregate[f"ild@{cutoff}"] = diversity_sum / rows.size if rows.size else 0.0
    return EvalResult(frame, aggregate)


def run_eval(
    model_name: str,
    track: str,
    part: Literal["val", "test"],
    config: dict,
    *,
    subset: str = "all",
    role: Role | None = None,
    model: Recommender | None = None,
    split_dir: Path | None = None,
    seed: int | None = None,
    tune_run: str | None = None,
) -> Path:
    directory = paths.PROC / f"split-{track}" if split_dir is None else Path(split_dir)
    split = load_split(directory)
    if split.track != track:
        raise ValueError(f"expected track {track!r}, loaded {split.track!r}")
    if seed is None:
        seed = config.get("seed", 0)
    if model is None:
        model = get_model(model_name)()
        model.fit(split.train, **(config | fit_context(split, track, directory) | {"seed": seed}))
    reference = paths.ART / "vectors" / f"{track}-base.npy"
    vecs = np.load(reference, mmap_mode="r", allow_pickle=False) if reference.is_file() else None
    result = evaluate(model, split, part, subset=subset, vecs_ref=vecs, split_dir=directory)
    if role is None:
        role = "candidate" if model_name in ("pustak-hybrid", "textknn-finetuned") else "baseline"
    metadata = dict(part=part, subset=subset, seed=seed, tune_run=tune_run)
    run = start_run(
        "eval", track, model_name, role, config | metadata, split_sha256=split.sha256
    )
    run.log(**result.metrics)
    run.save_table("per_user", result.per_user)
    return run.finish()


def cli_evaluate(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak evaluate")
    parser.add_argument("--model", required=True)
    parser.add_argument("--track", required=True, choices=("open", "goodreads"))
    parser.add_argument("--part", required=True, choices=("val", "test"))
    parser.add_argument("--subset", default="all", choices=("all", "cold_items"))
    parser.add_argument("--config", type=Path)
    parser.add_argument("--tune-run", help="Use the best settings of this tune run (for extra seeds)")
    parser.add_argument("--seed", type=int, help="Model seed for this evaluation")
    args = parser.parse_args(argv)
    if args.tune_run is not None:
        if args.config is not None:
            parser.error("--tune-run and --config cannot be used together")
        from pustak.runs import iter_runs

        tunes = [r for r in iter_runs() if r["id"] == args.tune_run]
        if not tunes or tunes[0]["kind"] != "tune" or tunes[0]["model"] != args.model:
            parser.error(f"no tune run {args.tune_run} for {args.model}")
        params = dict(tunes[0]["metrics"]["best_params"])
        print(run_eval(
            args.model, args.track, args.part, params, subset=args.subset,
            seed=args.seed, tune_run=args.tune_run,
        ))
        return 0
    config = {}
    if args.config is not None:
        suffix = args.config.suffix.lower()
        if suffix not in (".toml", ".json"):
            parser.error("--config requires a TOML or JSON file")
        try:
            with args.config.open("rb") as stream:
                config = tomllib.load(stream) if suffix == ".toml" else json.load(stream)
        except (OSError, ValueError) as exc:
            parser.error(str(exc))
        if not isinstance(config, dict):
            parser.error("the config must contain a mapping of model hyperparameters")
    print(run_eval(args.model, args.track, args.part, config, subset=args.subset))
    return 0
