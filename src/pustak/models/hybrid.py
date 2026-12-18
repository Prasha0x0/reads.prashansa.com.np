"""Combine tuned item neighbours, quantised text vectors and catalogue popularity."""

from __future__ import annotations

from copy import copy
from dataclasses import replace
from pathlib import Path
from typing import Literal

import numpy as np
import polars as pl
from scipy.sparse import csr_matrix

from pustak import cf as collaborative
from pustak import paths
from pustak.fusion import (
    FusionWeights,
    _mask,
    fused_scores_batch,
    item_directions,
    log_popularity,
    mmr,
    ranked_ids,
)
from pustak.models.base import BaseRecommender, register
from pustak.vectors import vector_path


@register("pustak-hybrid")
class Hybrid(BaseRecommender):
    name = "pustak-hybrid"

    def fit(
        self,
        train: csr_matrix,
        *,
        track: str,
        w_cf: float,
        w_txt: float,
        w_pop: float,
        k_neigh: int,
        dim: int,
        cf: str = "sansa",
        vectors: str = "finetuned",
        w_gems: float = 0.0,
        weights: Literal["rating", "binary"] = "rating",
        min_weight: int = 2,
        min_support: int = 1,
        logpop: np.ndarray | None = None,
        candidates: np.ndarray | None = None,
        train_user_rows: int | None = None,
        split_dir: str | None = None,
        **_: object,
    ) -> None:
        from pustak.encoder import quantize_int8
        from pustak.models.ease import TooLarge

        if weights not in ("rating", "binary") or min_weight not in (2, 3, 4):
            raise ValueError("Invalid profile weighting settings")
        filename = vector_path(track, vectors)
        directory = Path(split_dir) if split_dir is not None else paths.PROC / f"split-{track}"
        if candidates is None:
            candidate_file = directory / "candidates.npy"
            candidates = (
                np.load(candidate_file, mmap_mode="r") if candidate_file.exists()
                else np.unique(train.indices)
            )
        if cf == "ease" and candidates.size > 30_000:
            raise TooLarge("EASE requires at most 30000 candidates")
        if logpop is None:
            cols = ["id", "pop_ratings", "pop_readlog", "pop_lists"]
            if track == "goodreads":
                cols.append("pop_ucsd")
            cat = pl.read_parquet(paths.PROC / "catalogue.parquet", columns=cols)
            logpop = log_popularity(cat, track)
        item_vectors = np.load(filename, mmap_mode="r")
        if item_vectors.shape[0] != train.shape[1] or np.shape(logpop) != (train.shape[1],):
            raise ValueError("The training columns must match the shared catalogue")
        self.vecs, self.scale = quantize_int8(item_vectors)
        self.directions = item_directions(self.vecs, self.scale, dim)
        context = {
            "track": track,
            "candidates": candidates,
            "split_dir": str(directory),
            "n_items": train.shape[1],
            "train_user_rows": train.shape[0] if train_user_rows is None else train_user_rows,
        }
        self.S = collaborative.with_min_support(
            collaborative.load_or_build_S(track, cf, k_neigh, train, fit_context=context),
            train, min_support,
        )
        self.logpop = np.asarray(logpop, dtype=np.float32)
        self.w = FusionWeights(w_cf, w_txt, w_pop, k_neigh, dim, w_gems, weights, min_weight)
        self.gems = self.varied = 0.0

    def with_sliders(self, *, gems: float, varied: float, w_gems: float) -> Hybrid:
        if not 0 <= gems <= 1 or not 0 <= varied <= 1:
            raise ValueError("Slider settings must lie in [0, 1]")
        model = copy(self)
        model.w = replace(self.w, w_gems=w_gems)
        model.gems, model.varied = gems, varied
        return model

    def scores(self, foldin: csr_matrix, candidates: np.ndarray | None = None) -> np.ndarray:
        return fused_scores_batch(
            foldin, self.S, self.vecs, self.scale, self.logpop, self.w, self.gems, candidates,
            directions=self.directions,
        )

    def topk(
        self, foldin: csr_matrix, k: int, candidates: np.ndarray | None = None
    ) -> np.ndarray:
        if k < 0:
            raise ValueError("k must be nonnegative")
        users, n = foldin.shape
        picks = np.full((users, k), -1, dtype=np.int32)
        mask = _mask(candidates, n)
        ids = np.flatnonzero(mask).astype(np.int32)
        if not k or not ids.size:
            return picks
        batch = max(1, min(128, 2_000_000 // n))
        for start in range(0, users, batch):
            rows = self.scores(foldin[start:start + batch], mask)
            for offset, scores in enumerate(rows):
                if self.varied:
                    order = mmr(ids, scores, self.directions, 1 - 0.7 * self.varied, k)
                else:
                    order = ranked_ids(ids, scores, k)
                picks[start + offset, :order.size] = order
        return picks
