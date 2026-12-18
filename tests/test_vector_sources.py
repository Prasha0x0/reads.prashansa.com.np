from __future__ import annotations

import json
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import polars as pl
import pytest
from scipy.sparse import csr_matrix

from pustak import cf, fusion, layout, paths, query, tune
from pustak.encoder import BASES, quantize_int8
from pustak.models.hybrid import Hybrid


def test_hybrid_reads_base_only(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "ART", tmp_path)
    matrix = csr_matrix([[5, 0, 0]])
    floats = np.array([[1, 0], [0, 1], [-1, 0]], dtype=np.float32)
    (tmp_path / "vectors").mkdir()
    np.save(tmp_path / "vectors/open-base.npy", floats)
    monkeypatch.setattr(cf, "load_or_build_S", lambda *a, **kw: csr_matrix((3, 3)))
    model = Hybrid()
    model.fit(
        matrix, track="open", vectors="base", w_cf=0, w_txt=1, w_pop=0, k_neigh=1, dim=2,
        logpop=np.zeros(3), candidates=np.arange(3), split_dir=str(tmp_path),
    )
    np.testing.assert_array_equal(model.vecs, quantize_int8(floats)[0])
    np.testing.assert_array_equal(model.topk(matrix, 2), [[1, 2]])


@pytest.mark.parametrize("command", ["tune", "hybrid"])
def test_fixed_params_reach_trials_and_refit(tmp_path, monkeypatch, command):
    fits = []
    evals = []
    run = Mock()
    run.finish.return_value = tmp_path / "tune-id"
    start = Mock(return_value=run)
    split = SimpleNamespace(
        train=csr_matrix([[4]]), val_foldin=csr_matrix([[4]]), sha256="test",
        candidates=np.arange(1),
    )
    space = {
        "w_cf": {"type": "float", "low": 0.0, "high": 1.0},
        "dim": {"type": "categorical", "choices": [1, 2]},
    }

    class Model:
        def fit(self, train, **kwargs):
            fits.append(kwargs.copy())

    monkeypatch.setattr(tune, "_read_toml", lambda path: {"params": space})
    monkeypatch.setattr(tune, "_load_validation_split", lambda *args: split)
    monkeypatch.setattr(tune, "fit_context", lambda *args: {"track": "open"})
    monkeypatch.setattr(tune, "get_model", lambda name: Model)
    monkeypatch.setattr(tune, "evaluate", lambda *a, **kw: SimpleNamespace(metrics={"ndcg@20": 1}))
    monkeypatch.setattr(tune, "run_eval", lambda name, track, part, hp, **kw: evals.append(hp))
    monkeypatch.setattr(tune, "start_run", start)
    args = ["--track", "open", "--trials", "3"]
    fixed = {"vectors": "base"}
    if command == "tune":
        fixed["dim"] = 64
        assert tune.cli_tune([
            *args, "--model", "pustak-hybrid", "--set", "vectors=base", "--set", "dim=64",
        ]) == 0
    else:
        assert fusion.cli_hybrid([*args, "--tune", "--vectors", "base"]) == 0

    config = start.call_args.args[4]
    assert config["fixed"] == fixed
    assert fixed.keys().isdisjoint(config["space"])
    assert len(fits) == 4
    assert all(f.items() >= fixed.items() for f in fits)
    trials = run.save_table.call_args.args[1]
    assert all(json.loads(row).items() >= fixed.items() for row in trials["params"])
    best = run.log.call_args.kwargs["best_params"]
    assert fits[-1].items() >= best.items()
    assert best.items() >= fixed.items()
    assert evals == [best] * 4


@pytest.fixture
def tuned_catalogue(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "ART", tmp_path)
    monkeypatch.setattr(paths, "PROC", tmp_path)
    monkeypatch.setattr(cf, "iter_runs", lambda directory: [
        {
            "kind": "tune", "track": track, "model": "pustak-hybrid",
            "finished": date, "id": date, "metrics": {"best_params": {"vectors": source}},
        }
        for track, date, source in (
            ("open", "1", "finetuned"), ("open", "2", "base"), ("goodreads", "3", "finetuned")
        )
    ])
    (tmp_path / "vectors").mkdir()
    for source, value in (("finetuned", 1), ("base", 2)):
        np.save(tmp_path / "vectors" / f"open-{source}.npy", np.full((3, 4), value, np.float32))
    pl.DataFrame({"id": [0, 1, 2]}).write_parquet(tmp_path / "catalogue.parquet")
    return tmp_path


@pytest.mark.parametrize("override", [False, True])
def test_layout_cli_vector_source(tuned_catalogue, monkeypatch, override):
    expected = "finetuned" if override else "base"

    def project(vecs, method, seed, *, cat):
        assert Path(vecs.filename).name == f"open-{expected}.npy"
        return np.zeros((3, 2), dtype=np.uint16), np.zeros(3, dtype=np.uint16), []

    run = Mock()
    start = Mock(return_value=run)
    monkeypatch.setattr(layout, "_catalogue", lambda: pl.DataFrame())
    monkeypatch.setattr(layout, "map_layout", project)
    monkeypatch.setattr(layout, "trustworthiness_score", lambda *a, **kw: 1.0)
    monkeypatch.setattr(layout, "render_png", Mock())
    monkeypatch.setattr(layout, "_save_map", Mock())
    monkeypatch.setattr(layout, "start_run", start)
    args = ["--track", "open"]
    if override:
        args += ["--vectors", expected]
    assert layout.cli_layout(args) == 0
    assert start.call_args.args[4]["vectors"] == expected


@pytest.mark.parametrize("override", [False, True])
def test_query_cli_vector_source(tuned_catalogue, monkeypatch, override):
    folder = tuned_catalogue
    expected = "finetuned" if override else "base"
    teacher = folder / "encoder-open" if override else BASES["granite"]
    monkeypatch.setattr(query, "iter_runs", lambda: [{
        "kind": "embed", "track": "open", "model": "base", "finished": "1", "id": "1",
        "config": {"source": "granite"},
    }])
    monkeypatch.setattr(query, "load_split", lambda path: SimpleNamespace(sha256="test"))
    original_load = np.load
    loaded = []

    def load(path, **kwargs):
        loaded.append(path)
        return original_load(path, **kwargs)

    def distil(source, size, dim, out):
        assert source == teacher and size == 40000 and dim == 4
        out.mkdir(parents=True)

    def export(model, site):
        site.mkdir()
        (site / "query.json").write_bytes(b"{}")
        return {"files": {}, "vocab": 10}

    start = Mock(return_value=nullcontext(Mock()))
    monkeypatch.setattr(query.np, "load", load)
    monkeypatch.setattr(query, "distil_static", distil)
    monkeypatch.setattr(query, "export_query_files", export)
    monkeypatch.setattr(query, "start_run", start)
    args = ["--track", "open", "--variant", "q1-40k", "--build"]
    if override:
        args += ["--vectors", expected]
    assert query.cli_query(args) == 0
    assert loaded == [folder / "vectors" / f"open-{expected}.npy"]
    assert start.call_args.args[4]["vectors"] == expected


def test_query_cli_mood_source(tuned_catalogue, monkeypatch):
    folder = tuned_catalogue
    np.save(folder / "vectors" / "mood.npy", np.eye(3, 4, dtype=np.float32))
    monkeypatch.setattr(query, "load_split", lambda path: SimpleNamespace(sha256="test"))
    original_load = np.load
    loaded = []

    def load(path, **kwargs):
        loaded.append(path)
        return original_load(path, **kwargs)

    def distil(source, size, dim, out):
        assert source == folder / "encoder-mood" and size == 40000 and dim == 4
        out.mkdir(parents=True)

    def export(model, site):
        site.mkdir()
        (site / "query.json").write_bytes(b"{}")
        return {"files": {}, "vocab": 10}

    start = Mock(return_value=nullcontext(Mock()))
    monkeypatch.setattr(query.np, "load", load)
    monkeypatch.setattr(query, "distil_static", distil)
    monkeypatch.setattr(query, "export_query_files", export)
    monkeypatch.setattr(query, "start_run", start)
    args = ["--track", "open", "--variant", "q1-40k", "--vectors", "mood", "--build"]
    assert query.cli_query([*args, "--pca-dims", "2"]) == 0
    assert loaded == [folder / "vectors" / "mood.npy"]
    config = start.call_args.args[4]
    assert (config["vectors"], config["source"], config["pca_dims"]) == ("mood", "encoder-mood", 2)
    model = folder / "query" / "mood-q1-40k"
    assert json.loads((model / "teacher.json").read_bytes())["vectors"] == "mood"
    stored = query.load_pca(model)
    assert stored is not None and stored[1].shape == (2, 4)
    with pytest.raises(SystemExit):
        query.cli_query(["--track", "open", "--variant", "q1-40k", "--pca-dims", "2"])


def test_base_teacher_without_embed_history(monkeypatch):
    monkeypatch.setattr(query, "iter_runs", lambda: [])
    assert query._teacher_source("open", "base") == BASES["bekko"]
