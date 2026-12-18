"""Tune recommenders on fixed validation rows and refit the selected model."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import shutil
import tomllib
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from time import perf_counter
from typing import Any

import numpy as np
import optuna
import polars as pl
from scipy import sparse

from pustak import paths
from pustak.evaluate import evaluate, fit_context, run_eval
from pustak.models import get_model
from pustak.runs import start_run
from pustak.splits import Split, split_sha256
from pustak.vectors import SOURCES

SAMPLE_SEED = 20261217


@dataclass
class _ValidationSplit:
    directory: Path
    train: sparse.csr_matrix
    train_user_rows: int
    val_foldin: sparse.csr_matrix
    val_holdout: sparse.csr_matrix
    val_users: np.ndarray
    candidates: np.ndarray
    cold_items: np.ndarray

    @property
    def n_items(self) -> int:
        return self.train.shape[1]

    @property
    def sha256(self) -> str:
        return split_sha256(self.directory)


def _load_validation_split(directory: Path, track: str) -> _ValidationSplit:
    meta = json.loads((directory / "meta.json").read_bytes())
    if meta["track"] != track:
        raise ValueError(f"Expected a {track} split, found {meta['track']}")
    return _ValidationSplit(
        directory=directory,
        train=sparse.load_npz(directory / "train.npz"),
        train_user_rows=meta["train_user_rows"],
        val_foldin=sparse.load_npz(directory / "val_foldin.npz"),
        val_holdout=sparse.load_npz(directory / "val_holdout.npz"),
        val_users=np.load(directory / "val_users.npy", allow_pickle=False),
        candidates=np.load(directory / "candidates.npy", allow_pickle=False),
        cold_items=np.load(directory / "cold_items.npy", allow_pickle=False),
    )


def val_subsample_rows(
    split: Split | _ValidationSplit, n: int = 10000, seed: int = SAMPLE_SEED
) -> np.ndarray:
    if n < 0:
        raise ValueError("n must be nonnegative")
    rows = np.random.default_rng(seed).permutation(split.val_foldin.shape[0])
    return np.sort(rows[:n]).astype(np.int32, copy=False)


def _sample_rows(split: Split | _ValidationSplit, frac: float, seed: int) -> np.ndarray:
    if not 0 < frac <= 1:
        raise ValueError("frac must be in (0, 1]")
    users = split.train_user_rows
    if not 0 <= users <= split.train.shape[0]:
        raise ValueError("train_user_rows is outside the training matrix")
    size = max(1, math.floor(frac * users)) if users else 0
    return np.sort(np.random.default_rng(seed).permutation(users)[:size])


def train_user_subsample(
    split: Split | _ValidationSplit, frac: float = 0.2, seed: int = SAMPLE_SEED
) -> sparse.csr_matrix:
    rows = _sample_rows(split, frac, seed)
    baskets = np.arange(split.train_user_rows, split.train.shape[0])
    return split.train[np.concatenate((rows, baskets))]


def _read_toml(path: Path) -> dict:
    with path.open("rb") as stream:
        return tomllib.load(stream)


def _suggest(trial: optuna.Trial, name: str, spec: dict) -> Any:
    match spec["type"]:
        case "int":
            return trial.suggest_int(name, spec["low"], spec["high"], log=spec.get("log", False))
        case "float":
            return trial.suggest_float(name, spec["low"], spec["high"], log=spec.get("log", False))
        case "categorical":
            return trial.suggest_categorical(name, spec["choices"])
        case unknown:
            raise ValueError(f"Unknown type {unknown!r} for tuning parameter {name!r}")


def _journal_search(
    directory: Path, name: str, space: dict, budget: int, seed: int,
    measure: Callable[[dict, str], float], cleanup: Callable[[str], None],
) -> optuna.Study:
    from optuna.storages import JournalStorage
    from optuna.storages.journal import JournalFileBackend
    from optuna.trial import TrialState

    directory.mkdir(parents=True, exist_ok=True)
    storage = JournalStorage(JournalFileBackend(str(directory / "journal.log")))
    study = optuna.create_study(
        storage=storage, study_name=name, direction="maximize", load_if_exists=True,
        sampler=optuna.samplers.TPESampler(seed=seed),
    )
    # JournalStorage persists observations. Replay their suggestions in memory
    # to advance TPE's random generators exactly as in a single optimize call.
    sampler_study = optuna.create_study(
        direction="maximize", sampler=optuna.samplers.TPESampler(seed=seed)
    )
    history = study.trials
    for number in range(budget):
        proposal = sampler_study.ask()
        params = {key: _suggest(proposal, key, spec) for key, spec in space.items()}
        saved = history[number] if number < len(history) else None
        label = f"{name}-{number}"
        if saved is not None and saved.state == TrialState.COMPLETE:
            if saved.params != params:
                raise ValueError("The saved study differs from the seeded suggestion sequence")
            sampler_study.tell(proposal, saved.value)
            cleanup(label)
            continue
        if saved is None:
            study.enqueue_trial(params)
        if saved is None or saved.state == TrialState.WAITING:
            trial = study.ask()
        elif saved.state == TrialState.RUNNING:
            # Reattach to the interrupted trial, including any suggestions already logged.
            trial_id = storage.get_trial_id_from_study_id_trial_number(
                storage.get_study_id_from_name(name), number
            )
            trial = optuna.Trial(study, trial_id)
        else:
            raise ValueError(f"Unexpected state for trial {number}: {saved.state}")
        suggested = {key: _suggest(trial, key, spec) for key, spec in space.items()}
        if trial.number != number or suggested != params:
            raise ValueError("The active journal trial differs from its seeded suggestion")
        value = measure(params, label)
        study.tell(trial, value)
        sampler_study.tell(proposal, value)
        cleanup(label)
    return study


def tune(
    model_name: str,
    track: str,
    trials: int | None = None,
    *,
    seed: int = 0,
    split_dir: Path | str | None = None,
    space_file: Path | str | None = None,
    subsample: int = 10000,
    run_test: bool = True,
    fixed: dict | None = None,
) -> dict:
    tuning_dir = paths.CONFIG / "tuning"
    if trials is None:
        trials = _read_toml(tuning_dir / "budget.toml")["trials"][track]
    if type(trials) is not int or trials < 1:
        raise ValueError("The trial budget must be a positive integer")
    space_path = Path(space_file) if space_file is not None else tuning_dir / f"{model_name}.toml"
    fixed = dict(fixed or {})
    if model_name == "pustak-hybrid" and fixed.setdefault("vectors", "finetuned") not in SOURCES:
        raise ValueError("Hybrid vectors must be base or finetuned")
    space = {k: v for k, v in _read_toml(space_path)["params"].items() if k not in fixed}
    directory = Path(split_dir) if split_dir is not None else paths.PROC / f"split-{track}"
    split = _load_validation_split(directory, track)
    if model_name == "pustak-hybrid" and split.candidates.size > 30_000 and "cf" in space:
        space["cf"]["choices"] = [cf for cf in space["cf"]["choices"] if cf != "ease"]
    rows = val_subsample_rows(split, n=subsample)
    if not rows.size:
        raise ValueError("Tuning needs at least one validation row")

    full_context = fit_context(split, track, directory)
    trial_context = full_context.copy()
    sample_train = track == "goodreads" and model_name in {"ials", "sasrec"}
    if sample_train:
        selected = _sample_rows(split, 0.2, SAMPLE_SEED)
        baskets = np.arange(split.train_user_rows, split.train.shape[0])
        train = split.train[np.concatenate((selected, baskets))]
        trial_context["train_user_rows"] = int(selected.size)
        if model_name == "sasrec":
            trial_context["train_row_indices"] = selected
    else:
        train = split.train
    reserved = fixed.keys() & (trial_context.keys() | {"train"})
    if reserved:
        raise ValueError(f"Cannot override fit context with --set: {', '.join(sorted(reserved))}")
    text_model = model_name.startswith("textknn-")
    role = "candidate" if model_name in {"pustak-hybrid", "textknn-finetuned"} else "baseline"
    factory = get_model(model_name)

    def measure(params: dict, label: str | None = None) -> float:
        model = factory()
        kwargs = {"seed": seed} | params | fixed | trial_context
        if label is not None:
            kwargs["trial"] = label
        model.fit(train, **kwargs)
        result = evaluate(model, split, "val", users=rows, split_dir=directory)
        value = float(result.metrics["ndcg@20"])
        if not math.isfinite(value):
            raise ValueError("Validation NDCG@20 must be finite")
        return value

    def cleanup(label: str) -> None:
        checkpoint = paths.ART / f"{model_name}-{track}-{label}"
        if checkpoint.is_dir():
            shutil.rmtree(checkpoint)

    optuna.logging.set_verbosity(optuna.logging.WARNING)
    budget = trials if space else 1
    started = perf_counter()
    refit_context = full_context.copy()
    if getattr(factory, "RESUMABLE", False):
        identity = [
            track, model_name, split.sha256, seed, SAMPLE_SEED, subsample,
            list(space.items()), trials, sorted(fixed.items()),
        ]
        if (version := getattr(factory, "EVALUATION_VERSION", None)) is not None:
            identity.append(version)
        name = hashlib.sha256(json.dumps(identity, sort_keys=True).encode("utf-8")).hexdigest()
        study = _journal_search(
            paths.ART / f"tune-{track}-{model_name}", name, space, budget, seed, measure, cleanup,
        )
        refit_context["trial"] = f"{name}-refit"
    else:
        study = optuna.create_study(
            direction="maximize", sampler=optuna.samplers.TPESampler(seed=seed)
        )

        def objective(trial: optuna.Trial) -> float:
            return measure({name: _suggest(trial, name, spec) for name, spec in space.items()})

        study.optimize(objective, n_trials=budget)
    elapsed = perf_counter() - started
    best = study.best_params | fixed
    records = [
        {
            "number": trial.number,
            "params": json.dumps(trial.params | fixed, sort_keys=True, allow_nan=False),
            "value": trial.value,
            "seconds": trial.duration.total_seconds(),
        }
        for trial in study.trials
    ]
    config = {
        "trials": trials,
        "part": "val",
        "users": "val-subsample",
        "subsample": subsample,
        "sampled_val_rows": int(rows.size),
        "train_user_fraction": 0.2 if sample_train else 1.0,
        "space": space,
        "fixed": fixed,
    }
    run = start_run(
        "tune", track, model_name, role, config,
        split_sha256=split.sha256,
        seeds={"sampler": seed, "subsample": SAMPLE_SEED},
    )
    run.save_table("trials", pl.DataFrame(records))
    run.log(**{
        "best_ndcg@20": study.best_value,
        "best_params": best,
        "trials_done": len(records),
        "trials_budget": trials,
        "space_empty": not space,
        "search_seconds": elapsed,
    })
    tune_id = run.finish().name

    fitted = factory()
    fitted.fit(split.train, **({"seed": seed} | best | refit_context))
    subsets = ("all", "cold_items") if text_model or model_name == "pustak-hybrid" else ("all",)
    for part in (("val", "test") if run_test else ("val",)):
        for subset in subsets:
            run_eval(
                model_name, track, part, best, subset=subset, model=fitted, split_dir=directory,
                tune_run=tune_id, seed=best.get("seed", seed),
            )
    if "trial" in refit_context:
        cleanup(refit_context["trial"])
    return best


def _assignment(text: str) -> tuple[str, Any]:
    name, separator, raw = text.partition("=")
    if not separator or not name.isidentifier() or not raw:
        raise argparse.ArgumentTypeError("Expected --set key=value")
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        value = raw
    return name, value


def cli_tune(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak tune")
    parser.add_argument("--model", required=True)
    parser.add_argument("--track", required=True, choices=("open", "goodreads"))
    parser.add_argument("--trials", type=int)
    parser.add_argument("--no-test", action="store_true")
    parser.add_argument("--set", dest="fixed", type=_assignment, action="append", default=[],
                        metavar="KEY=VALUE", help="Fix a model parameter for all trials and refit")
    args = parser.parse_args(argv)
    tune(args.model, args.track, args.trials, run_test=not args.no_test, fixed=dict(args.fixed))
    return 0
