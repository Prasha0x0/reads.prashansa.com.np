from __future__ import annotations

import json

import numpy as np
import polars as pl
import pytest

from pustak import artifacts as wire
from pustak import paths
from pustak.export import entries, export_site, json_bytes
from pustak.query import (
    SHIPPED_VARIANT,
    SHIPPED_VECTORS,
    _memo,
    _normalize,
    _run_config,
    evaluate_queries,
    fit_pca,
    load_pca,
    project,
    query_dir,
    save_pca,
)
from pustak.runs import start_run
from pustak.vectors import MOOD, vector_path


def _unit_rows(rows: int, width: int, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    v = rng.normal(size=(rows, width)).astype(np.float32)
    v *= np.linspace(3, 0.2, width, dtype=np.float32)
    return v / np.linalg.norm(v, axis=1, keepdims=True)


def test_pca_fit_is_deterministic_and_orthonormal():
    v = _unit_rows(300, 12, 3)
    mean, components, kept = fit_pca(v, 5, sample=200)
    again = fit_pca(v, 5, sample=200)
    np.testing.assert_array_equal(mean, again[0])
    np.testing.assert_array_equal(components, again[1])
    assert mean.shape == (12,) and components.shape == (5, 12)
    assert mean.dtype == components.dtype == np.float32
    np.testing.assert_allclose(components @ components.T, np.eye(5), atol=1e-5)
    largest = components[np.arange(5), np.abs(components).argmax(axis=1)]
    assert np.all(largest > 0)
    assert 0 < kept < 1
    with pytest.raises(ValueError, match="dimensions"):
        fit_pca(v, 13)


def test_pca_projection_round_trip(tmp_path):
    v = _unit_rows(100, 8, 5)
    mean, components, kept = fit_pca(v, 8)
    assert kept == pytest.approx(1.0)
    centred = v - mean
    # With every component kept, the projection loses nothing.
    np.testing.assert_allclose(centred @ components.T @ components, centred, atol=1e-5)
    projected = project(v, (mean, components))
    np.testing.assert_allclose(np.linalg.norm(projected, axis=1), 1, atol=1e-5)
    unit = _normalize(centred)
    np.testing.assert_allclose(projected @ projected.T, unit @ unit.T, atol=1e-5)
    # An empty query stays empty, and no projection only normalises.
    assert not project(np.zeros((1, 8), np.float32), (mean, components)).any()
    np.testing.assert_allclose(project(3 * v[:2], None), v[:2], atol=1e-6)

    save_pca(tmp_path, (mean, components[:3]), dims=3)
    stored = load_pca(tmp_path)
    assert stored is not None
    np.testing.assert_array_equal(stored[0], mean)
    np.testing.assert_array_equal(stored[1], components[:3])
    save_pca(tmp_path, None)
    assert load_pca(tmp_path) is None


def test_projected_evaluation_ranks_student_and_teacher_in_one_space():
    items = _unit_rows(40, 6, 7)
    projection = fit_pca(items, 3)[:2]
    rng = np.random.default_rng(8)
    noisy = items[:5] + rng.normal(scale=0.05, size=(5, 6)).astype(np.float32)
    lookup = {f"q{i}": row for i, row in enumerate(noisy)}
    calls = []

    def teacher(texts: list[str]) -> np.ndarray:
        calls.extend(texts)
        return _normalize(np.stack([lookup[t] for t in texts]))

    queries = pl.DataFrame({"query": list(lookup), "relevant": [[i] for i in range(5)]})
    cached = _memo(teacher)
    scores = evaluate_queries(cached, items, queries, teacher_fn=cached, projection=projection)
    manual = evaluate_queries(
        lambda texts: project(teacher(texts), projection), project(items, projection), queries
    )
    for key in ("recall@20", "ndcg@20", "recall@50", "ndcg@50"):
        assert scores[key] == pytest.approx(manual[key])
    assert scores["teacher_recall@50"] == scores["recall@50"]
    assert scores["overlap@50"] == pytest.approx(1.0)
    assert calls.count("q0") == 2  # Once for the cached encoder, once for the manual check.


def test_only_the_mood_space_is_shipped():
    mood = {"vectors": MOOD, "source": "encoder-mood"}
    finetuned = {"vectors": "finetuned", "source": "encoder-open"}
    assert SHIPPED_VECTORS == MOOD
    config = _run_config(mood, "open", SHIPPED_VARIANT, SHIPPED_VECTORS,
                         queries="subject-en", pca_dims=128)
    assert config["shipped"] is True and config["pca_dims"] == 128 and config["track"] == "open"
    assert not _run_config(mood, "open", "q2", SHIPPED_VECTORS, queries="subject-en")["shipped"]
    assert not _run_config(mood, "open", "teacher", SHIPPED_VECTORS,
                           queries="subject-en")["shipped"]
    assert not _run_config(finetuned, "open", SHIPPED_VARIANT, SHIPPED_VECTORS,
                           queries="subject-en")["shipped"]


def _mood_inputs(width: int = 16, dims: int = 4, run_dims: int | None = None):
    """A built mood space: item vectors, a static encoder, its projection and a shipped run."""
    n = 72
    v = _unit_rows(n, width, 11)
    np.save(vector_path("open", MOOD), v)
    model = query_dir("open", MOOD, SHIPPED_VARIANT)
    site = model / "site"
    site.mkdir(parents=True)
    files = {"tokenizer": "tokenizer.json", "emb": "emb.bin", "scale": "scale.bin"}
    (site / files["emb"]).write_bytes(np.arange(2 * width, dtype="i1").tobytes())
    (site / files["scale"]).write_bytes(np.ones(2, "<f2").tobytes())
    (site / files["tokenizer"]).write_bytes(json_bytes({
        "version": "1.0", "model": {
            "type": "WordLevel", "vocab": {"[UNK]": 0, "river": 1}, "unk_token": "[UNK]",
        },
    }))
    (site / "query.json").write_bytes(json_bytes({
        "vocab": 2, "dim": width, "normalize": True, "files": files, "vectors": MOOD,
    }))
    projection = None
    if dims:
        projection = fit_pca(v, dims)[:2]
    save_pca(model, projection, dims=dims)
    settings = {
        "vectors": MOOD, "source": "encoder-mood", "track": "open", "queries": "subject-en",
        "shipped": True, "pca_dims": dims if run_dims is None else run_dims,
    }
    run = start_run("query", "open", SHIPPED_VARIANT, "candidate", settings)
    run.log(**{"recall@50": 0.5, "teacher_recall@50": 0.5})
    run.finish()
    return v, projection, run.id


def test_export_writes_one_shared_mood_group(tmp_path, inputs):
    v, projection, run_id = _mood_inputs()
    out = tmp_path / "export"
    m = export_site(runs=inputs, out=out)
    mood = m["mood"]
    assert (mood["dim"], mood["pca_dims"], mood["variant"]) == (4, 4, SHIPPED_VARIANT)
    assert mood["runs"] == [run_id]
    assert set(mood["files"]) == {"query", "moodpca", "moodvec", "moodscale"}
    assert all("query" not in version["files"] for version in m["versions"].values())
    records = [entry for group in mood["files"].values() for entry in group]
    assert all(entry["path"].startswith("shared/query/") for entry in records)
    assert {entry["path"] for entry in records} <= {entry["path"] for entry in entries(m)}

    components, mean = wire.read_pca((out / mood["files"]["moodpca"][0]["path"]).read_bytes())
    np.testing.assert_array_equal(components, projection[1])
    np.testing.assert_array_equal(mean, projection[0])

    parts = mood["files"]["moodvec"]
    assert [part["start"] for part in parts] == [0] and parts[0]["rows"] == len(v)
    rows = np.vstack([wire.read_vec(out / part["path"]) for part in parts])
    count, cols, payload = wire.unpack((out / mood["files"]["moodscale"][0]["path"]).read_bytes(),
                                       "vecscale")
    assert (count, cols) == (len(v), 1)
    scales = np.frombuffer(payload, "<f2").astype(np.float32)
    restored = rows.astype(np.float32) * scales[:, None]
    np.testing.assert_allclose(restored, project(v, projection), atol=0.01)

    meta_path = next(e["path"] for e in mood["files"]["query"] if "/query." in e["path"])
    meta = json.loads((out / meta_path).read_bytes())
    assert (meta["vocab"], meta["dim"], meta["vectors"]) == (2, 16, MOOD)
    for name in meta["files"].values():
        assert f"shared/query/{name}" in {entry["path"] for entry in mood["files"]["query"]}
    emb = (out / "shared/query" / meta["files"]["emb"]).read_bytes()
    assert wire.unpack(emb, "emb")[:2] == (2, 16)


def test_export_without_projection_ships_encoder_width_rows(tmp_path, inputs):
    v, _, _ = _mood_inputs(dims=0)
    m = export_site(("open",), inputs, tmp_path / "export")
    mood = m["mood"]
    assert (mood["dim"], mood["pca_dims"]) == (16, 0)
    assert "moodpca" not in mood["files"]
    rows = wire.read_vec(tmp_path / "export" / mood["files"]["moodvec"][0]["path"])
    assert rows.shape == v.shape


def test_export_rejects_a_projection_from_another_run(tmp_path, inputs):
    _mood_inputs(dims=4, run_dims=8)
    with pytest.raises(ValueError, match="4 dimensions"):
        export_site(("open",), inputs, tmp_path / "export")


def test_export_without_mood_space_keeps_version_query_files(tmp_path, inputs):
    m = export_site(("open",), inputs, tmp_path / "export")
    assert "mood" not in m
    assert all(e["path"].startswith("open/query/") for e in m["versions"]["open"]["files"]["query"])
    assert not (paths.ART / "query" / f"{MOOD}-{SHIPPED_VARIANT}").exists()
