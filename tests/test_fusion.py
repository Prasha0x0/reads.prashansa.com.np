from __future__ import annotations

import json
from dataclasses import replace

import numpy as np
import polars as pl
import pytest
from scipy.sparse import csr_matrix

from pustak import cf, paths
from pustak.fusion import (
    GEMS_GRID,
    FusionWeights,
    Profile,
    choose_w_gems,
    explain,
    fused_scores,
    fused_scores_batch,
    log_popularity,
    mmr,
    norm,
    profile_from_row,
)
from pustak.models import get_model


@pytest.fixture
def catalogue():
    vectors = np.array([[4, 0], [0, 4], [3, 4], [4, 0], [0, 0]], dtype=np.int8)
    neighbours = np.zeros((5, 5), dtype=np.float32)
    neighbours[0, 2:4] = [0.8, 0.4]
    neighbours[1, 2] = 1
    pop = np.array([0, 0, 7, 1, 2], dtype=np.float32)
    return (
        csr_matrix(neighbours), vectors, np.full(5, 0.25, np.float16), pop,
        FusionWeights(1, 1, 0.3, 2, 2, 1),
    )


def test_explain_uses_fusion_weights(catalogue):
    S, vectors, scale, _, w = catalogue
    p = Profile([0, 1], [0.6, 0.8])
    w = replace(w, w_cf=0.1)
    reasons = explain(2, p, S, vectors, top=4, w=w, scale=scale)
    cf_std = np.std([0, 0, 1.28, 0.24, 0])
    text_std = np.std([0.6, 0.8, 1, 0.6, 0])
    assert [(r.book, r.kind) for r in reasons] == [
        (1, "text"), (0, "text"), (1, "cf"), (0, "cf")
    ]
    assert [r.amount for r in reasons] == pytest.approx([
        0.64 / text_std, 0.36 / text_std, 0.08 / cf_std, 0.048 / cf_std,
    ])
    assert explain(2, p, S, vectors, w=w) == reasons[:3]
    assert all(r.kind == "cf" for r in explain(2, p, S, vectors, w=replace(w, w_txt=0)))
    assert explain(2, p, S, vectors, w=w, candidates=np.array([2])) == []


def test_negative_book_lowers_neighbours(catalogue):
    S, vecs, scale, pop, w = catalogue
    w = replace(w, w_txt=0, w_pop=0)
    positive = fused_scores(Profile([0], [1]), S, vecs, scale, pop, w)
    signed = fused_scores(Profile([0, 1], [1, -1]), S, vecs, scale, pop, w)
    assert positive[2] > positive[3]
    assert signed[2] < signed[3]
    assert signed[2] < positive[2]


def test_single_book_profile_finite(catalogue):
    scores = fused_scores(Profile([4], [0.2]), *catalogue)
    assert np.isfinite(scores[:4]).all()
    assert np.isneginf(scores[4])
    assert scores.dtype == np.float32


def test_only_negatives_profile_falls_back(catalogue):
    scores = fused_scores(Profile([1], [-1]), *catalogue)
    assert np.isneginf(scores[1])
    assert np.isfinite(scores[[0, 2, 3, 4]]).all()
    ids = [0, 2, 3, 4]
    np.testing.assert_array_equal(np.argsort(scores[ids]), np.argsort(catalogue[3][ids]))


def test_prior_only_when_empty_profile(catalogue):
    S, vecs, scale, pop, w = catalogue
    ids = np.array([0, 2, 4])
    scores = fused_scores(Profile([], []), S, vecs, scale, pop, replace(w, w_pop=0), 1, ids)
    np.testing.assert_allclose(scores[ids], norm(pop[ids]))
    assert np.isneginf(scores[[1, 3]]).all()


def test_gems_zero_equals_no_penalty(catalogue):
    S, vecs, scale, pop, w = catalogue
    p = Profile([0], [1])
    np.testing.assert_array_equal(
        fused_scores(p, *catalogue, gems=0),
        fused_scores(p, S, vecs, scale, pop, replace(w, w_gems=0), gems=1),
    )


def test_gems_lowers_popular_items(catalogue):
    p = Profile([0], [1])
    base = fused_scores(p, *catalogue)
    penalised = fused_scores(p, *catalogue, gems=1)
    assert penalised[2] < base[2]
    assert penalised[1] > base[1]


def test_mmr_lambda_one_is_identity(catalogue):
    scores = np.array([8, 1, 8, 2, -np.inf], dtype=np.float32)
    ids = np.array([4, 3, 2, 1, 0])
    np.testing.assert_array_equal(mmr(ids, scores, catalogue[1], 1, 10), [0, 2, 3, 1])


def test_mmr_large_cutoff():
    ids = np.arange(520)
    vectors = np.ones((len(ids), 1), dtype=np.float32)
    vectors[499:] = -1
    scores = -ids.astype(np.float32)
    np.testing.assert_array_equal(mmr(ids, scores, vectors, 1, 250), ids[:250])
    assert mmr(ids, scores, vectors, 0, 250)[:2].tolist() == [0, 499]


def test_mmr_varied_zero_identity(catalogue):
    vectors = catalogue[1]
    scores = np.array([5, 4.8, 1, 4.9, 0])
    ids = np.array([0, 1, 3])
    np.testing.assert_array_equal(mmr(ids, scores, vectors, 1 - 0.7 * 0, 2), [0, 3])
    np.testing.assert_array_equal(mmr(ids, scores, vectors, 0, 2), [0, 1])


def test_split_weight_mapping():
    p = profile_from_row(csr_matrix([[-1, 0, 1, 2, 3, 4, 5]]))
    np.testing.assert_array_equal(p.items, [0, 2, 3, 4, 5, 6])
    np.testing.assert_allclose(p.weights, [-1, -1, 0.2, 0.4, 0.8, 1])


def test_popularity_uses_track_and_catalogue_id():
    cat = pl.DataFrame({
        "id": [1, 0], "pop_ratings": [2, 0], "pop_readlog": [0, 1],
        "pop_lists": [1, 0], "pop_ucsd": [0, 7],
    })
    np.testing.assert_allclose(log_popularity(cat, "open"), np.log1p([1, 3]))
    np.testing.assert_allclose(log_popularity(cat, "goodreads"), np.log1p([8, 3]))


def test_batch_equals_single(catalogue, tmp_path, monkeypatch):
    S, vecs, _, pop, w = catalogue
    monkeypatch.setattr(paths, "ART", tmp_path)
    candidates = np.arange(5, dtype=np.int32)

    def build(track, cf, k, train, *, fit_context):
        assert fit_context["split_dir"] == str(tmp_path)
        assert fit_context["track"] == track == "open"
        assert fit_context["n_items"] == 5
        assert fit_context["train_user_rows"] == 3
        np.testing.assert_array_equal(fit_context["candidates"], np.arange(5))
        return S

    monkeypatch.setattr(cf, "load_or_build_S", build)
    (tmp_path / "vectors").mkdir()
    floats = vecs.astype(np.float32)
    floats /= np.maximum(1, np.linalg.norm(floats, axis=1, keepdims=True))
    np.save(tmp_path / "vectors" / "open-finetuned.npy", floats)
    rows = csr_matrix([[5, 1, 0, 0, 0], [0, 0, 0, 0, 2], [0, -1, 0, 0, 0], [0] * 5])
    hybrid = get_model("pustak-hybrid")()
    hybrid.fit(
        rows, track="open", w_cf=w.w_cf, w_txt=w.w_txt, w_pop=w.w_pop,
        w_gems=w.w_gems, k_neigh=w.k_neigh, dim=w.dim, logpop=pop,
        candidates=candidates, split_dir=str(tmp_path), train_user_rows=3, extra_option=True,
    )
    hybrid = hybrid.with_sliders(gems=0.25, varied=0, w_gems=w.w_gems)
    args = (S, hybrid.vecs, hybrid.scale, pop, w, hybrid.gems)
    for candidates in (None, np.array([1, 2, 3, 4])):
        expected = np.stack([
            fused_scores(profile_from_row(rows[i]), *args, candidates) for i in range(rows.shape[0])
        ])
        actual = hybrid.scores(rows, candidates)
        assert actual.dtype == np.float32
        np.testing.assert_allclose(actual, expected, atol=1e-6)
        np.testing.assert_allclose(fused_scores_batch(rows, *args, candidates), expected, atol=1e-6)
        picks = hybrid.topk(rows, 5, candidates)
        for ranking, scores in zip(picks, expected, strict=True):
            ids = np.flatnonzero(np.isfinite(scores))
            order = ids[np.argsort(-scores[ids], kind="stable")]
            np.testing.assert_array_equal(ranking[:len(order)], order)
            assert (ranking[len(order):] == -1).all()


def test_latest_cf_cache(tmp_path, monkeypatch):
    from pustak import models

    train = csr_matrix([[3, 4]])
    params = []

    class ToyCF:
        def fit(self, train, *, value):
            params.append(value)
            self.value = value

    monkeypatch.setattr(models, "get_model", lambda name: ToyCF)
    monkeypatch.setattr(cf, "S_from", lambda model, k: csr_matrix([[0, model.value], [0, 0]]))
    kwargs = dict(runs_dir=tmp_path / "runs", art=tmp_path / "artifacts")

    def record(run_id, finished, value):
        directory = kwargs["runs_dir"] / run_id
        directory.mkdir(parents=True)
        data = dict(
            id=run_id, finished=finished, kind="tune", track="open", model="rp3beta",
            metrics={"best_params": {"value": value}},
        )
        (directory / "run.json").write_text(json.dumps(data), encoding="utf-8")

    def load():
        return cf.load_or_build_S("open", "rp3beta", 1, train, **kwargs)

    with pytest.raises(FileNotFoundError, match="rp3beta.*open"):
        load()
    record("z", "2026-12-01", 1)
    record("a", "2026-12-02", 2)
    assert load()[0, 1] == 2
    assert load()[0, 1] == 2
    path = kwargs["art"] / "cf" / "open-rp3beta-k1.npz"
    assert cf.load_S(path)[0, 1] == 2
    record("b", "2026-12-03", 3)
    assert load()[0, 1] == 2 + 1
    assert params == [2, 3]


def test_gems_weight_selected_on_validation(monkeypatch):
    from types import SimpleNamespace

    from pustak import evaluate

    calls = []

    class Model:
        def with_sliders(self, *, gems, varied, w_gems):
            assert varied == 0
            return gems * w_gems

    def measure(weight, split, part, **kwargs):
        assert part == "val"
        calls.append(weight)
        return SimpleNamespace(metrics={"long_tail@50": 0.2 + 0.2 * weight})

    monkeypatch.setattr(evaluate, "evaluate", measure)
    monkeypatch.setattr(evaluate, "item_popularity", lambda split: np.ones(1))
    assert choose_w_gems(Model(), object()) == 1
    assert calls == [0, *GEMS_GRID[:GEMS_GRID.index(1.0) + 1]]
