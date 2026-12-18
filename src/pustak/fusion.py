"""Score books from signed reading histories and measure the two reader controls."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Literal

import numpy as np
import polars as pl
from scipy.sparse import csr_matrix

from pustak import paths
from pustak.cf import latest_tune_run
from pustak.models.textknn import _normalize_rows
from pustak.vectors import SOURCES

if TYPE_CHECKING:
    from pustak.models.hybrid import Hybrid
    from pustak.splits import Split


@dataclass(frozen=True)
class Profile:
    items: np.ndarray
    weights: np.ndarray

    def __post_init__(self) -> None:
        raw = np.asarray(self.items)
        if raw.size and (
            raw.dtype.kind not in "iu" or raw.min() < 0 or raw.max() > np.iinfo(np.int32).max
        ):
            raise ValueError("Profile ids must be nonnegative int32 integers")
        items = raw.astype(np.int32, copy=False)
        weights = np.asarray(self.weights, dtype=np.float32)
        if items.ndim != 1 or items.shape != weights.shape:
            raise ValueError("A profile needs one weight per item")
        if np.any(items < 0) or not np.isfinite(weights).all():
            raise ValueError("Profile ids must be nonnegative and weights must be finite")
        object.__setattr__(self, "items", items)
        object.__setattr__(self, "weights", weights)


@dataclass(frozen=True)
class FusionWeights:
    w_cf: float
    w_txt: float
    w_pop: float
    k_neigh: int
    dim: int
    w_gems: float = 0.0
    weights: Literal["rating", "binary"] = "rating"
    min_weight: int = 2


@dataclass(frozen=True)
class Reason:
    book: int
    kind: Literal["cf", "text"]
    amount: float


def _split_weights(rows: csr_matrix, mode: str = "rating", min_weight: int = 2) -> csr_matrix:
    matrix = csr_matrix(rows, dtype=np.float32, copy=True)
    matrix.sum_duplicates()
    matrix.eliminate_zeros()
    values = matrix.data
    if not np.isin(values, [-1, 1, 2, 3, 4, 5]).all():
        raise ValueError("Fold-in rows must use the split rating and shelf weights")
    if mode == "binary":
        if min_weight not in (2, 3, 4):
            raise ValueError("Binary min_weight must be 2, 3 or 4")
        # Keep the indices of zero-weight books so they remain masked.
        matrix.data = (values >= min_weight).astype(np.float32)
    elif mode in ("rating", "split"):
        table = np.array([0, -1, 0.2, 0.4, 0.8, 1, -1], dtype=np.float32)
        matrix.data = table[values.astype(np.intp)]
    else:
        raise ValueError(f"Unknown profile weight mode {mode!r}")
    return matrix


def profile_from_row(
    row: csr_matrix, mode: str = "rating", min_weight: int = 2, *, weights_rule: str = "split"
) -> Profile:
    if row.shape[0] != 1 or weights_rule != "split":
        raise ValueError("Expected one row with split weights")
    weights = _split_weights(row, mode, min_weight)
    return Profile(weights.indices, weights.data)


def _mask(candidates: np.ndarray | None, n: int) -> np.ndarray:
    if candidates is None:
        return np.ones(n, dtype=bool)
    ids = np.asarray(candidates)
    if ids.dtype == bool:
        if ids.shape != (n,):
            raise ValueError("Candidate mask has the wrong shape")
        return ids
    if ids.ndim != 1 or (ids.size and ids.dtype.kind not in "iu"):
        raise ValueError("Expected a vector of candidate ids")
    if np.any(ids < 0) or np.any(ids >= n):
        raise ValueError("Candidate id outside the catalogue")
    mask = np.zeros(n, dtype=bool)
    mask[ids.astype(np.intp, copy=False)] = True
    return mask


def norm(x: np.ndarray, mask: np.ndarray | None = None) -> np.ndarray:
    """Standardise the candidate columns of each row. Other columns receive zero."""
    x = np.asarray(x, dtype=np.float32)
    selected = _mask(mask, x.shape[-1])
    out = np.zeros_like(x)
    if selected.any():
        values = x[..., selected]
        mean = values.mean(axis=-1, keepdims=True, dtype=np.float64)
        std = values.std(axis=-1, keepdims=True, dtype=np.float64)
        out[..., selected] = (values - mean) / np.where(std > 0, std, 1)
    return out


def log_popularity(cat: pl.DataFrame, track: str) -> np.ndarray:
    columns = ["pop_ratings", "pop_readlog", "pop_lists"]
    if track == "goodreads":
        columns.append("pop_ucsd")
    elif track != "open":
        raise ValueError(f"Unknown track {track!r}")
    cat = cat.sort("id")
    if not np.array_equal(cat["id"].to_numpy(), np.arange(cat.height)):
        raise ValueError("Catalogue ids must cover 0 through N-1")
    total = pl.sum_horizontal([pl.col(c).fill_null(0).cast(pl.Int64) for c in columns])
    return cat.select(total.log1p().cast(pl.Float32)).to_series().to_numpy()


def item_directions(vecs: np.ndarray, scale: np.ndarray, dim: int) -> np.ndarray:
    """Dequantise and normalise the selected Matryoshka prefix."""
    if vecs.ndim != 2 or not 0 < dim <= vecs.shape[1]:
        raise ValueError("Requested dimension outside the vector file")
    factors = np.asarray(scale, dtype=np.float32).reshape(-1, 1)
    if factors.shape[0] != vecs.shape[0]:
        raise ValueError("Expected one quantisation scale per book")
    return _normalize_rows(np.asarray(vecs[:, :dim], dtype=np.float32) * factors)


def _adjust_gems(
    scores: np.ndarray, prior: np.ndarray, candidates: np.ndarray, strength: float
) -> None:
    """At the first validation grid weight, one popularity IQR spans the pool's score range."""
    ids = ranked_ids(candidates, scores, 200)
    if ids.size < 2:
        return
    popularity = prior[ids].astype(np.float64)
    ordered = np.sort(popularity)
    last = ids.size - 1
    low, high = ordered[0], ordered[last]
    if high == low:
        return
    iqr = ordered[3 * last // 4] - ordered[last // 4]
    base = scores[ids].astype(np.float64)
    spread = base[0] - base[last]
    slope = (strength / 0.25) * (spread or 1.0) / (iqr or high - low)
    center = (high + low) / 2

    # The uniform tail deduction preserves the order and eligibility of the shortlist.
    np.subtract(scores, slope * (high - center), out=scores, dtype=np.float64)
    scores[ids] = base - slope * (popularity - center)


def _score_profiles(
    rows: csr_matrix,
    S: csr_matrix,
    directions: np.ndarray,
    logpop: np.ndarray,
    w: FusionWeights,
    gems: float,
    candidates: np.ndarray | None,
) -> np.ndarray:
    users, n = rows.shape
    if S.shape != (n, n) or directions.shape[0] != n or np.shape(logpop) != (n,):
        raise ValueError("Profiles, neighbours, vectors and popularity must share catalogue ids")
    mask = _mask(candidates, n)
    prior = norm(logpop, mask)
    scores = np.empty((users, n), dtype=np.float32)
    scores[:] = w.w_pop * prior
    active = np.flatnonzero(np.asarray((rows > 0).getnnz(axis=1)) > 0)
    if active.size:
        history = rows[active]
        if w.w_cf:
            scores[active] += w.w_cf * norm((history @ S).toarray(), mask)
        if w.w_txt:
            readers = _normalize_rows(history @ directions)
            scores[active] += w.w_txt * norm(readers @ directions.T, mask)
    if not (w.weights == "binary" and w.w_cf > 0 and w.w_txt == 0 and w.w_pop == 0):
        empty = np.ones(users, dtype=bool)
        empty[active] = False
        scores[empty] = prior
    scores[:, ~mask] = -np.inf
    owners = np.repeat(np.arange(users), np.diff(rows.indptr))
    scores[owners, rows.indices] = -np.inf
    strength = gems * w.w_gems
    if strength > 0 and active.size and (w.w_cf > 0 or w.w_txt > 0):
        ids = np.flatnonzero(mask)
        for user in active:
            _adjust_gems(scores[user], prior, ids, strength)
    return scores


def fused_scores(
    p: Profile,
    S: csr_matrix,
    vecs: np.ndarray,
    scale: np.ndarray,
    logpop: np.ndarray,
    w: FusionWeights,
    gems: float = 0.0,
    candidates: np.ndarray | None = None,
) -> np.ndarray:
    if np.any(p.items >= S.shape[0]):
        raise ValueError("Profile item outside the catalogue")
    row = csr_matrix(
        (p.weights, p.items, [0, p.items.size]), shape=(1, S.shape[0]), copy=True
    )
    row.sum_duplicates()
    return _score_profiles(
        row, S, item_directions(vecs, scale, w.dim), logpop, w, gems, candidates
    )[0]


def fused_scores_batch(
    foldin_rows: csr_matrix,
    S: csr_matrix,
    vecs: np.ndarray,
    scale: np.ndarray,
    logpop: np.ndarray,
    w: FusionWeights,
    gems: float = 0.0,
    candidates: np.ndarray | None = None,
    *,
    directions: np.ndarray | None = None,
) -> np.ndarray:
    """Score split rows together. A fitted model can reuse its item directions."""
    if directions is None:
        directions = item_directions(vecs, scale, w.dim)
    rows = _split_weights(foldin_rows, w.weights, w.min_weight)
    return _score_profiles(rows, S, directions, logpop, w, gems, candidates)


def ranked_ids(ids: np.ndarray, scores: np.ndarray, k: int) -> np.ndarray:
    """Select the best finite scores. Break ties by catalogue id."""
    values = scores[ids]
    valid = np.isfinite(values)
    ids, values = ids[valid], values[valid]
    if k <= 0:
        return ids[:0]
    if ids.size > k:
        boundary = np.partition(values, values.size - k)[-k]
        above = np.flatnonzero(values > boundary)
        ties = np.flatnonzero(values == boundary)
        slots = k - above.size
        if ties.size > slots:
            ties = ties[np.argpartition(ids[ties], slots - 1)[:slots]]
        keep = np.concatenate((above, ties))
        ids, values = ids[keep], values[keep]
    return ids[np.lexsort((ids, -values))]


def mmr(
    cands: np.ndarray, scores: np.ndarray, vecs: np.ndarray, lam: float, k: int
) -> np.ndarray:
    """Rerank up to max(200, 2*k) finite candidates. Break ties by initial rank."""
    if not 0 <= lam <= 1 or k < 0:
        raise ValueError("MMR needs lambda in [0, 1] and a nonnegative cutoff")
    ids = ranked_ids(np.asarray(cands, dtype=np.int32), np.asarray(scores), max(200, 2 * k))
    count = min(k, ids.size)
    if lam == 1 or count < 2:
        return ids[:count]
    relevance = norm(scores[ids])
    vectors = _normalize_rows(np.asarray(vecs[ids], dtype=np.float32))
    result = np.empty(count, dtype=np.int32)
    used = np.zeros(ids.size, dtype=bool)
    similarity = np.full(ids.size, -np.inf, dtype=np.float32)
    best = 0
    for slot in range(count):
        result[slot] = ids[best]
        if slot + 1 < count:
            used[best] = True
            np.maximum(similarity, vectors @ vectors[best], out=similarity)
            objective = lam * relevance - (1 - lam) * similarity
            objective[used] = -np.inf
            best = int(np.argmax(objective))
    return result


def explain(
    i: int,
    p: Profile,
    S: csr_matrix,
    vecs: np.ndarray,
    top: int = 3,
    *,
    w: FusionWeights | None = None,
    candidates: np.ndarray | None = None,
    scale: np.ndarray | None = None,
) -> list[Reason]:
    """Rank positive source terms using the scoring pass's weights and candidate dispersion."""
    if top < 0:
        raise ValueError("top must be nonnegative")
    mask = _mask(candidates, S.shape[0])
    if not top or not mask[i] or not np.any(p.weights > 0):
        return []
    if w is None:
        w = FusionWeights(1.0, 1.0, 0.0, 0, vecs.shape[1])
    reasons: list[Reason] = []

    def add(
        kind: Literal["cf", "text"], weight: float, totals: np.ndarray, amounts: np.ndarray
    ) -> None:
        std = totals[mask].std(dtype=np.float64)
        if std > 0:
            for j in np.flatnonzero(amounts > 0):
                amount = weight * float(amounts[j]) / std
                reasons.append(Reason(int(p.items[j]), kind, float(amount)))

    if w.w_cf > 0:
        sources = S[p.items].astype(np.float32, copy=False)
        totals = np.asarray(sources.T @ p.weights).ravel()
        amounts = p.weights * sources[:, i].toarray().ravel()
        add("cf", w.w_cf, totals, amounts, ) if False else add("cf", w.w_cf, totals, amounts)
    if w.w_txt > 0:
        if scale is None:
            directions = _normalize_rows(np.asarray(vecs[:, :w.dim], dtype=np.float32))
        else:
            directions = item_directions(vecs, scale, w.dim)
        sources = directions[p.items]
        reader = p.weights @ sources
        totals = directions @ reader
        amounts = p.weights * (sources @ directions[i])
        add("text", w.w_txt, totals, amounts)
    reasons.sort(key=lambda reason: (-reason.amount, reason.book, reason.kind))
    return reasons[:top]


# Small steps first: the smallest weight that doubles the long-tail share costs the least accuracy.
GEMS_GRID = (0.02, 0.04, 0.06, 0.1, 0.15, 0.25, 0.5, 1.0, 2.0, 4.0)


def choose_w_gems(model: Hybrid, split: Split) -> float:
    """Select the first qualifying validation penalty. Use the grid limit if none qualify."""
    from pustak.evaluate import evaluate, item_popularity

    pop = item_popularity(split)

    def tail(gems: float, weight: float) -> float:
        configured = model.with_sliders(gems=gems, varied=0, w_gems=weight)
        result = evaluate(configured, split, "val", ks=(50,), pop=pop, batch=64)
        return result.metrics["long_tail@50"]

    baseline = tail(0, 0)
    for weight in GEMS_GRID:
        share = tail(1, weight)
        if share > 0 and share >= 2 * baseline:
            return weight
    return GEMS_GRID[-1]


def slider_curves(track: str, best_params: dict, *, part: str = "test") -> list[Path]:
    from pustak.evaluate import evaluate, fit_context, item_popularity
    from pustak.models.hybrid import Hybrid
    from pustak.runs import start_run
    from pustak.splits import load_split
    from pustak.tune import _load_validation_split

    if part not in ("val", "test"):
        raise ValueError("Expected val or test")
    directory = paths.PROC / f"split-{track}"
    validation = _load_validation_split(directory, track)
    best_params = {"vectors": "finetuned"} | best_params
    model = Hybrid()
    model.fit(validation.train, **(best_params | fit_context(validation, track, directory)))
    weight = choose_w_gems(model, validation)
    del validation
    split = load_split(directory)
    pop = item_popularity(split)
    reference = np.load(paths.ART / "vectors" / f"{track}-base.npy", mmap_mode="r")
    outputs = []
    for slider in ("gems", "varied"):
        for value in (0.0, 0.25, 0.5, 0.75, 1.0):
            settings = {"gems": 0.0, "varied": 0.0, slider: value}
            configured = model.with_sliders(**settings, w_gems=weight)
            metrics = evaluate(
                configured, split, part, pop=pop, vecs_ref=reference, batch=64
            ).metrics
            config = best_params | dict(slider=slider, value=value, w_gems=weight, part=part)
            run = start_run(
                "slider", track, model.name, "candidate", config, split_sha256=split.sha256
            )
            run.log(**{key: metrics[key] for key in ("ndcg@20", "long_tail@50", "ild@50")})
            outputs.append(run.finish())
    return outputs


def cli_hybrid(argv: list[str]) -> int:
    from pustak.evaluate import run_eval
    from pustak.tune import tune

    parser = argparse.ArgumentParser(prog="pustak hybrid")
    parser.add_argument("--track", required=True, choices=("open", "goodreads"))
    parser.add_argument("--tune", action="store_true")
    parser.add_argument("--trials", type=int)
    parser.add_argument("--vectors", choices=SOURCES)
    parser.add_argument("--sliders", action="store_true")
    args = parser.parse_args(argv)
    if args.trials is not None and not args.tune:
        parser.error("--trials requires --tune")
    if args.vectors is not None and not args.tune:
        parser.error("--vectors requires --tune. Slider and evaluation runs use the tuned source.")
    if args.tune:
        best = tune(
            "pustak-hybrid", args.track, args.trials, fixed={"vectors": args.vectors or "finetuned"}
        )
    else:
        record = latest_tune_run(args.track, "pustak-hybrid")
        best = {"vectors": "finetuned"} | record["metrics"]["best_params"]
        if not args.sliders:
            run_eval("pustak-hybrid", args.track, "test", best, tune_run=record["id"])
    if args.sliders:
        slider_curves(args.track, best)
    return 0
