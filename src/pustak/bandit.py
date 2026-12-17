"""Compare session policies on the same readers and fused candidate lists."""

from __future__ import annotations

import argparse
from collections.abc import Callable, Sequence
from functools import partial
from itertools import product
from pathlib import Path

import numpy as np
import polars as pl
from scipy.linalg import cho_factor, cho_solve, solve_triangular
from scipy.sparse import csr_matrix
from sklearn.utils.extmath import randomized_svd
from threadpoolctl import threadpool_limits

from pustak import paths
from pustak.cf import latest_tune_run
from pustak.runs import iter_runs, start_run
from pustak.splits import Split, load_split, split_sha256
from pustak.vectors import vector_path

STEPS = (5, 10, 20)
CANDIDATE_LIMIT = 2000
type ScoreFn = Callable[[csr_matrix], np.ndarray]


class LinTS:
    def __init__(
        self, d: int = 64, prior_prec: float = 1.0, noise: float = 1.0, seed: int = 0
    ) -> None:
        if d < 1 or not np.isfinite(prior_prec) or prior_prec <= 0:
            raise ValueError("Dimension and prior precision must be positive")
        if not np.isfinite(noise) or noise <= 0:
            raise ValueError("Noise must be finite and positive")
        self.d = d
        self.prior_prec = prior_prec
        self.noise = noise
        self.rng = np.random.default_rng(seed)
        self.reset(np.zeros(d))

    def reset(self, prior_mean_feats: np.ndarray) -> None:
        mean = np.asarray(prior_mean_feats, dtype=np.float64)
        if mean.shape != (self.d,) or not np.isfinite(mean).all():
            raise ValueError("Expected one finite prior mean per feature")
        self.A = self.prior_prec * np.eye(self.d)
        self.b = self.prior_prec * mean

    @property
    def mean(self) -> np.ndarray:
        return cho_solve(cho_factor(self.A, lower=True), self.b)

    def sample_scores(self, cands_feats: np.ndarray) -> np.ndarray:
        """Draw the feature contribution to add to the fused offset."""
        lower, _ = cho_factor(self.A, lower=True, check_finite=False)
        mean = cho_solve((lower, True), self.b, check_finite=False)
        delta = solve_triangular(
            lower, self.rng.standard_normal(self.d), lower=True, trans="T", check_finite=False
        )
        return cands_feats @ (mean + delta)

    def update(self, feat: np.ndarray, reward: float) -> None:
        x = np.asarray(feat, dtype=np.float64)
        if x.shape != (self.d,) or not np.isfinite(x).all() or not np.isfinite(reward):
            raise ValueError("Expected a finite feature vector and reward")
        self.A += np.outer(x, x) / self.noise**2
        self.b += reward * x / self.noise**2


class Greedy(LinTS):
    def sample_scores(self, cands_feats: np.ndarray) -> np.ndarray:
        return cands_feats @ self.mean


class NoUpdate(LinTS):
    """Keep the fused offset for every candidate."""

    def sample_scores(self, cands_feats: np.ndarray) -> np.ndarray:
        return np.zeros(len(cands_feats), dtype=np.float64)

    def update(self, feat: np.ndarray, reward: float) -> None:
        pass


def _projection(vecs: np.ndarray, d: int, seed: int) -> tuple[np.ndarray, np.ndarray]:
    vecs = np.asarray(vecs, dtype=np.float32)
    if vecs.ndim != 2 or min(vecs.shape) == 0 or d < 1 or not np.isfinite(vecs).all():
        raise ValueError("PCA needs a nonempty finite matrix and a positive dimension")
    mean = vecs.mean(axis=0, dtype=np.float64).astype(np.float32)
    rank = min(d, len(vecs) - 1, vecs.shape[1])
    components = np.zeros((d, vecs.shape[1]), dtype=np.float32)
    if rank:
        _, _, components[:rank] = randomized_svd(
            vecs - mean, n_components=rank, random_state=seed
        )
    return components, mean


def fit_pca(vecs: np.ndarray, d: int = 64, seed: int = 0) -> np.ndarray:
    """Return components in rows. Subtract the catalogue mean before projection."""
    return _projection(vecs, d, seed)[0]


def _features(
    track: str, seed: int, vecs: np.ndarray | None, *, save: bool, vectors: str = "finetuned"
) -> np.ndarray:
    if vecs is None:
        vecs = np.load(vector_path(track, vectors), mmap_mode="r")
    vecs = np.asarray(vecs, dtype=np.float32)
    components, mean = _projection(vecs, 64, seed)
    if save:
        folder = paths.ensure(paths.ART / "bandit")
        np.save(folder / f"{track}-pca64.npy", components)
        np.save(folder / f"{track}-pca64-mean.npy", mean)
    return (vecs - mean) @ components.T


def _latest_hybrid(track: str) -> dict:
    tune = latest_tune_run(track, "pustak-hybrid")
    if tune["config"].get("part") != "val":
        raise ValueError(f"The latest hybrid tune for {track} must use validation users")
    return tune


def _hybrid_scores(split: Split, track: str, tune: dict) -> ScoreFn:
    from pustak.evaluate import fit_context
    from pustak.models.hybrid import Hybrid

    model = Hybrid()
    context = fit_context(split, track, paths.PROC / f"split-{track}")
    model.fit(split.train, **(tune["metrics"]["best_params"] | context))
    return lambda row: model.scores(row)[0]


def _candidates(scores: np.ndarray, candidates: np.ndarray, row: csr_matrix) -> np.ndarray:
    scores = np.asarray(scores, dtype=np.float32)
    if scores.shape != (row.shape[1],):
        raise ValueError("score_fn must return one score per catalogue item")
    keep = np.isfinite(scores[candidates])
    seen = row.indices[row.data != 0]
    keep &= ~np.isin(candidates, seen)
    ids = candidates[keep]
    values = scores[ids]
    if len(ids) > CANDIDATE_LIMIT:
        boundary = len(ids) - CANDIDATE_LIMIT
        cutoff = np.partition(values, boundary)[boundary]
        above = ids[values > cutoff]
        tied = ids[values == cutoff][:CANDIDATE_LIMIT - len(above)]
        ids = np.concatenate((above, tied[:CANDIDATE_LIMIT - len(above)]))
    return ids[np.lexsort((ids, -scores[ids]))]


def _offset(scores: np.ndarray) -> np.ndarray:
    values = np.asarray(scores, dtype=np.float64)
    if not values.size:
        return values.copy()
    std = values.std()
    return (values - values.mean()) / std if std else np.zeros_like(values)


def _play(
    policy: LinTS,
    features: np.ndarray,
    offset: np.ndarray,
    relevant: np.ndarray,
    steps: Sequence[int],
) -> dict[str, int]:
    shown = np.zeros(len(features), dtype=bool)
    rewards = np.zeros(max(steps), dtype=np.int32)
    for turn in range(min(len(rewards), len(features))):
        scores = offset + policy.sample_scores(features)
        scores[shown] = -np.inf
        pick = int(np.argmax(scores))
        shown[pick] = True
        rewards[turn] = relevant[pick]
        policy.update(features[pick], 1.0 if relevant[pick] else -1.0)
    cumulative = rewards.cumsum()
    result = {}
    for step in steps:
        count = int(cumulative[step - 1])
        result[f"hits@{step}"] = count
        result[f"hit@{step}"] = int(count > 0)
    return result


type PolicyFactory = Callable[..., LinTS]


def _simulate_many(
    factories: dict[str, PolicyFactory],
    foldin: csr_matrix,
    holdout: csr_matrix,
    candidates: np.ndarray,
    features: np.ndarray,
    score_fn: ScoreFn,
    steps: Sequence[int],
    users: int,
    seed: int,
) -> dict[str, pl.DataFrame]:
    if not len(steps) or any(int(k) != k or k < 1 for k in steps):
        raise ValueError("Steps must be positive integers")
    if users < 1 or foldin.shape[0] == 0:
        raise ValueError("Simulation needs at least one reader")
    if foldin.shape != holdout.shape or features.shape[0] != foldin.shape[1]:
        raise ValueError("Split matrices and item features must align")
    candidates = np.unique(candidates)
    rng = np.random.default_rng(seed)
    rows = rng.choice(foldin.shape[0], min(users, foldin.shape[0]), replace=False)
    d = features.shape[1]
    records: dict[str, list[dict]] = {name: [] for name in factories}
    with threadpool_limits(limits=1, user_api="blas"):
        for index in rows:
            row = foldin.getrow(index)
            scores = np.asarray(score_fn(row))
            ids = _candidates(scores, candidates, row)
            x = features[ids].astype(np.float64)
            offset = _offset(scores[ids])
            target = holdout.getrow(index)
            relevant = np.isin(ids, target.indices[target.data > 0])
            policy_seed = int(rng.integers(2**32))
            for name, factory in factories.items():
                policy = factory(d=d, seed=policy_seed)
                counts = _play(policy, x, offset, relevant, steps)
                records[name].append({"row": int(index), **counts})
    return {name: pl.DataFrame(items) for name, items in records.items()}


def simulate(
    policy_factory: PolicyFactory,
    split: Split,
    track: str,
    steps: Sequence[int] = STEPS,
    users: int = 2000,
    seed: int = 0,
    *,
    part: str = "test",
    score_fn: ScoreFn | None = None,
    vecs: np.ndarray | None = None,
) -> pl.DataFrame:
    """Return per-reader hit indicators and cumulative counts at each cutoff.

    The factory receives d and seed as keywords. Bind other settings with partial.
    """
    if part not in ("test", "val"):
        raise ValueError("Unknown simulation part")
    vectors = "finetuned"
    if score_fn is None or vecs is None:
        tune = _latest_hybrid(track)
        vectors = tune["metrics"]["best_params"].get("vectors", "finetuned")
        if score_fn is None:
            score_fn = _hybrid_scores(split, track, tune)
    frames = _simulate_many(
        {"policy": policy_factory},
        getattr(split, f"{part}_foldin"),
        getattr(split, f"{part}_holdout"),
        split.candidates,
        _features(track, seed, vecs, save=False, vectors=vectors),
        score_fn,
        steps,
        users,
        seed,
    )
    return frames["policy"]


def _cached_settings(track: str, sha: str, hybrid_id: str) -> dict | None:
    runs = (
        run for run in iter_runs()
        if (run["kind"], run["track"], run["model"]) == ("bandit", track, "bandit")
        and run.get("split_sha256") == sha
        and run["config"].get("hybrid_run") == hybrid_id
        and run["config"].get("grid_part") == "val"
        and run["config"].get("offset") == "fused_zscore"
        and not run.get("error")
    )
    latest = max(runs, key=lambda run: (run["finished"], run["id"]), default=None)
    return latest["config"] if latest else None


def cli_bandit_sim(argv: list[str]) -> int:
    from pustak.tune import _load_validation_split

    parser = argparse.ArgumentParser(prog="pustak bandit-sim")
    parser.add_argument("--track", choices=("open", "goodreads"), required=True)
    parser.add_argument("--part", choices=("test", "val"), default="test")
    parser.add_argument("--users", type=int, default=2000)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--grid", action="store_true")
    args = parser.parse_args(argv)
    if args.users < 1:
        parser.error("--users must be positive")

    track = args.track
    directory: Path = paths.PROC / f"split-{track}"
    tune = _latest_hybrid(track)
    vectors = tune["metrics"]["best_params"].get("vectors", "finetuned")
    sha = split_sha256(directory)
    if tune.get("split_sha256") and tune["split_sha256"] != sha:
        raise ValueError("The latest hybrid tune used a different split")
    cached = None if args.grid else _cached_settings(track, sha, tune["id"])
    validation = _load_validation_split(directory, track)
    scorer = _hybrid_scores(validation, track, tune)
    features = _features(track, args.seed, None, save=True, vectors=vectors)
    trials = []
    if cached is None:
        settings = list(product((1, 10, 100, 1000), (0.5, 1, 2)))
        factories = {
            str(i): partial(LinTS, prior_prec=precision, noise=noise)
            for i, (precision, noise) in enumerate(settings)
        }
        frames = _simulate_many(
            factories, validation.val_foldin, validation.val_holdout, validation.candidates,
            features, scorer, (10,), args.users, args.seed,
        )
        for i, (precision, noise) in enumerate(settings):
            trials.append({
                "prior_prec": precision, "noise": noise, "hit@10": frames[str(i)]["hit@10"].mean()
            })
        best = max(trials, key=lambda trial: trial["hit@10"])
    else:
        best = cached

    hp = {key: best[key] for key in ("prior_prec", "noise")}
    if args.part == "val":
        foldin, holdout, candidates = (
            validation.val_foldin, validation.val_holdout, validation.candidates
        )
    else:
        del validation
        split = load_split(directory)
        foldin, holdout, candidates = split.test_foldin, split.test_holdout, split.candidates
        del split

    frames = _simulate_many(
        {"none": NoUpdate, "greedy": partial(Greedy, **hp), "thompson": partial(LinTS, **hp)},
        foldin, holdout, candidates, features, scorer, STEPS, args.users, args.seed,
    )
    config = {
        **vars(args), **hp, "grid_part": "val", "hybrid_run": tune["id"], "offset": "fused_zscore",
        "candidate_limit": CANDIDATE_LIMIT, "grid_objective": "thompson.hit@10", "vectors": vectors,
    }
    run = start_run(
        "bandit", track, "bandit", "candidate", config, split_sha256=sha, seeds={"seed": args.seed}
    )
    if trials:
        run.save_table("validation_grid", pl.DataFrame(trials))
    tables = []
    for name, frame in frames.items():
        run.log(**{
            f"{name}.{key}": frame[key].mean() for key in frame.columns if key != "row"
        })
        tables.append(frame.with_columns(pl.lit(name).alias("policy")))
    run.log(n_users=frames["none"].height)
    run.save_table("per_user", pl.concat(tables))
    print(run.finish())
    return 0
