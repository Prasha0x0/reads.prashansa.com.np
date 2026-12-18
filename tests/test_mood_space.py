from __future__ import annotations

import hashlib
import json
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import numpy as np
import polars as pl
import pytest

from pustak import artifacts as wire
from pustak import paths, t1
from pustak.export import entries, export_site, json_bytes
from pustak.mood import QUANTIZATION, MoodRows, browser_encode, browser_project, vector_digest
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
    np.testing.assert_allclose(centred @ components.T @ components, centred, atol=1e-5)
    projected = project(v, (mean, components))
    np.testing.assert_allclose(np.linalg.norm(projected, axis=1), 1, atol=1e-5)
    unit = _normalize(centred)
    np.testing.assert_allclose(projected @ projected.T, unit @ unit.T, atol=1e-5)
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
    assert calls.count("q0") == 2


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


def _tiny_transformer(site: Path, width: int) -> None:
    from tokenizers import Tokenizer, models, pre_tokenizers, processors

    vocab = {"[UNK]": 0, "[CLS]": 1, "river": 2, "[SEP]": 3, "[PAD]": 4, "quiet": 5}
    tokenizer = Tokenizer(models.WordLevel(vocab, unk_token="[UNK]"))
    tokenizer.pre_tokenizer = pre_tokenizers.Whitespace()
    tokenizer.post_processor = processors.TemplateProcessing(
        single="[CLS] $A [SEP]", special_tokens=[("[CLS]", 1), ("[SEP]", 3)]
    )
    meta = {
        "vocab": len(vocab), "dim": width, "intermediate": 12, "layers": 2, "heads": 2,
        "first_attn_norm": False, "eps": 1e-5, "rope_theta": 160000, "max_length": 64,
        "cls_id": 1, "sep_id": 3, "pad_id": 4, "unk_id": 0,
        "encoder_kind": "t1", "normalize": True, "pooling": "mean", "vectors": MOOD,
    }
    rng = np.random.default_rng(13)
    weights = {
        name: rng.normal(1 if len(shape) == 1 else 0, 0.18, shape).astype(np.float32)
        for name, shape in t1.shapes(meta)
    }
    emb = rng.normal(size=(len(vocab), width)).astype(np.float32)
    t1.write_model(site, meta, tokenizer, emb, weights.__getitem__)


def _mood_inputs(
    width: int = 16, dims: int = 4, run_dims: int | None = None, *, variant: str = "q4",
):
    n = 72
    v = _unit_rows(n, width, 11)
    np.save(vector_path("open", MOOD), v)
    model = query_dir("open", MOOD, variant)
    site = model / "site"
    site.mkdir(parents=True)
    if variant == "t1":
        _tiny_transformer(site, width)
    else:
        files = {"tokenizer": "tokenizer.json", "emb": "emb.bin", "scale": "scale.bin"}
        (site / files["emb"]).write_bytes(np.arange(2 * width, dtype="i1").tobytes())
        (site / files["scale"]).write_bytes(np.ones(2, "<f2").tobytes())
        (site / files["tokenizer"]).write_bytes(json_bytes({
            "version": "1.0", "pre_tokenizer": {"type": "Whitespace"}, "added_tokens": [],
            "padding": None, "truncation": None, "normalizer": None, "post_processor": None,
            "decoder": None, "model": {
                "type": "WordLevel", "vocab": {"[UNK]": 0, "river": 1}, "unk_token": "[UNK]",
            },
        }))
        (site / "query.json").write_bytes(json_bytes({
            "vocab": 2, "dim": width, "normalize": True, "files": files, "vectors": MOOD,
        }))
    digest = vector_digest(v)
    projection = fit_pca(v, dims)[:2] if dims else None
    save_pca(model, projection, dims=dims, vector_sha256=digest)
    settings = {
        "vectors": MOOD, "source": "encoder-mood", "track": "open", "queries": "subject-en",
        "shipped": True, "pca_dims": dims if run_dims is None else run_dims,
        "vector_sha256": digest, "quantization": QUANTIZATION,
    }
    run = start_run("query", "open", variant, "candidate", settings)
    run.log(**{"recall@50": 0.5, "teacher_recall@50": 0.5})
    run.finish()
    return v, projection, run.id


def test_export_writes_one_shared_mood_group(tmp_path, inputs):
    v, projection, run_id = _mood_inputs()
    out = tmp_path / "export"
    m = export_site(runs=inputs, out=out)
    mood = m["mood"]
    assert (mood["dim"], mood["pca_dims"], mood["variant"]) == (4, 4, "q4")
    assert mood["runs"] == [run_id]
    assert mood["vector_sha256"] == vector_digest(v)
    assert mood["quantization"] == QUANTIZATION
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
    packed = MoodRows(v, projection)
    np.testing.assert_array_equal(packed.rows, rows)
    assert packed.scales.astype("<f2").tobytes() == bytes(payload)
    restored = rows.astype(np.float32) * packed.scales[:, None]
    np.testing.assert_allclose(restored, project(v, projection), atol=0.01)

    meta_path = next(e["path"] for e in mood["files"]["query"] if "/query." in e["path"])
    meta = json.loads((out / meta_path).read_bytes())
    assert (meta["vocab"], meta["dim"], meta["vectors"]) == (2, 16, MOOD)
    for name in meta["files"].values():
        assert f"shared/query/{name}" in {entry["path"] for entry in mood["files"]["query"]}
    emb = (out / "shared/query" / meta["files"]["emb"]).read_bytes()
    assert wire.unpack(emb, "emb")[:2] == (2, 16)


@pytest.mark.parametrize("dims", [0, 4])
def test_worker_reads_byte_exact_t1_export(tmp_path, inputs, dims):
    v, projection, run_id = _mood_inputs(variant="t1", dims=dims)
    model = query_dir("goodreads", MOOD, "t1")
    assert model == query_dir("open", MOOD, "t1") == paths.ART / "query" / "mood-t1"
    site = model / "site"
    raw = (site / "query.json").read_bytes()
    meta = json.loads(raw)
    out = tmp_path / "export"
    manifest = export_site(("open",), inputs, out)
    mood = manifest["mood"]
    assert mood["variant"] == "t1" and mood["runs"] == [run_id]
    assert set(mood["files"]) == {"query", "moodvec", "moodscale"} | ({"moodpca"} if dims else set())
    expected_files = {"query": raw}
    expected_files.update({role: (site / name).read_bytes() for role, name in meta["files"].items()})
    records = mood["files"]["query"]
    assert len(records) == len(expected_files) == 7
    for record in records:
        role = Path(record["path"]).name.split(".")[0]
        data = expected_files.pop(role)
        digest = hashlib.sha256(data).hexdigest()
        suffix = "json" if role in {"query", "tokenizer"} else "bin"
        assert record == {
            "path": f"shared/query/{role}.{digest[:10]}.{suffix}",
            "sha256": digest, "bytes": len(data),
        }
        assert (out / record["path"]).read_bytes() == data
    assert not expected_files

    script = Path(__file__).resolve().parents[1] / "site/tests/helpers/query-release.mjs"
    result = subprocess.run(
        ["node", "--experimental-strip-types", str(script), str(out), "quiet river quiet"],
        capture_output=True, text=True, encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    response = json.loads(result.stdout)
    assert response["built"] == manifest["built"] and not response["empty"]
    # Five tokens exercise the four-token kernel and the one-token tail in each layer.
    vector = t1.forward(meta, t1.read_model(site, meta), [1, 5, 2, 5, 3])
    rows = MoodRows(v, projection)
    ids = rows.rank(vector[None, :], np.arange(len(v)), 5)[0]
    assert [p["id"] for p in response["picks"]] == ids.tolist()
    projected = browser_project(vector[None, :], projection)[0]
    scores = (rows.rows[ids].astype(np.float64) @ projected) * rows.scales[ids]
    np.testing.assert_allclose([p["score"] for p in response["picks"]], scores, atol=2e-5)


@pytest.mark.parametrize("corruption", ["role", "header", "payload"])
def test_export_rejects_corrupt_t1_before_publication(tmp_path, inputs, corruption):
    _mood_inputs(variant="t1")
    site = query_dir("open", MOOD, "t1") / "site"
    meta = json.loads((site / "query.json").read_bytes())
    if corruption == "role":
        del meta["files"]["dense-scale"]
        (site / "query.json").write_bytes(json_bytes(meta))
        message = "file roles"
    else:
        path = site / meta["files"]["dense"]
        data = bytearray(path.read_bytes())
        data[0 if corruption == "header" else -1] ^= 1
        path.write_bytes(data)
        message = "header" if corruption == "header" else "content hash"
    out = tmp_path / "export"
    with pytest.raises(ValueError, match=message):
        export_site(("open",), inputs, out)
    assert not (out / "manifest.json").exists()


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


@pytest.mark.parametrize("dims", [0, 4])
def test_same_shape_vector_replacement_fails_export(tmp_path, inputs, dims):
    v, _, _ = _mood_inputs(dims=dims)
    v[-1, -1] += 1
    np.save(vector_path("", MOOD), v)
    with pytest.raises(ValueError, match="vectors"):
        export_site(("open",), inputs, tmp_path / "export")
    assert not (tmp_path / "export/manifest.json").exists()


def test_projection_requires_provenance_and_usable_dimensions(tmp_path):
    for dims in (0, 3):
        save_pca(tmp_path, (np.ones(2), np.ones((dims, 2))))
        with pytest.raises(ValueError, match="Invalid projection"):
            load_pca(tmp_path)
    save_pca(tmp_path, (np.ones(2), np.eye(2)))
    with pytest.raises(ValueError, match="Re-fit"):
        load_pca(tmp_path, vector_sha256="0" * 64)


def test_simultaneous_projection_writes_publish_one_complete_archive(tmp_path, monkeypatch):
    saved = np.savez
    written = Barrier(2)

    def together(path, **arrays):
        saved = Barrier if False else np_savez
        saved(path, **arrays)
        written.wait(timeout=5)

    np_savez = saved
    monkeypatch.setattr(np, "savez", together)

    def publish(value):
        save_pca(tmp_path, (np.full(2, value), np.full((1, 2), value)), value=value)

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(publish, [1, 2]))
    with np.load(tmp_path / "pca.npz") as archive:
        winner = json.loads(archive["meta"].tobytes())["value"]
        assert winner in (1, 2)
        assert np.all(archive["mean"] == winner) and np.all(archive["components"] == winner)
    assert [p.name for p in tmp_path.iterdir()] == ["pca.npz"]


def test_site_tokenizer_weights_and_unknown_ids(inputs):
    _mood_inputs(width=2, dims=0)
    site = query_dir("open", MOOD, "q4") / "site"
    meta = json.loads((site / "query.json").read_bytes())
    meta["normalize"] = False
    meta["files"]["weights"] = "weights.bin"
    (site / "weights.bin").write_bytes(np.array([1, 0.25], "<f2").tobytes())
    (site / "query.json").write_bytes(json_bytes(meta))
    texts = ["", "अज्ञात", "river अज्ञात river"]
    actual = browser_encode(site, texts, 2)
    np.testing.assert_array_equal(actual[texts[0]], [0, 0])
    np.testing.assert_array_equal(actual[texts[1]], [0, 0])
    np.testing.assert_array_equal(actual[texts[2]], [0.5, 0.75])


def test_empty_judgments_quantization_tie_and_catalogue_competitors():
    items = np.array([[1, 0], [1, 0.001], *([[0, 1]] * 51)], np.float32)
    rows = MoodRows(items, None)
    vectors = np.array([[0, 1], [0, 0]], np.float32)
    ids = np.arange(len(items))
    assert rows.rank(vectors[:1], ids[:2], 1)[0].tolist() == [0]
    assert rows.rank(vectors[:1], ids, 2)[0].tolist() == [2, 3]
    assert rows.rank(vectors[:1], ids[3:], 2)[0].tolist() == [3, 4]
    queries = pl.DataFrame({"query": ["known", "unknown"], "relevant": [[0], [0]]})

    def encode(texts):
        return vectors

    scores = evaluate_queries(encode, items, queries, teacher_fn=encode, mood_rows=rows)
    assert scores["n_queries"] == 2 and scores["n_unjudged"] == 0
    assert scores["recall@50"] == scores["teacher_recall@50"] == 0
    assert scores["overlap@50"] == pytest.approx(0.5) and scores["teacher_top50_ndcg@20"] == pytest.approx(0.5)


def test_browser_projection_rounding_and_zero_after_centering():
    x = np.array([[1, 2**-12, 2**-12]], np.float32)
    expected = (x.astype(np.float64) / np.sqrt(1 + 2**-23)).astype(np.float32)
    np.testing.assert_array_equal(browser_project(x, None), expected)
    identity = (np.zeros(3, np.float32), np.eye(3, dtype=np.float32))
    np.testing.assert_array_equal(browser_project(x, identity), expected)
    centered = (x[0].copy(), identity[1])
    rows = MoodRows(x, centered)
    assert rows.rank(vectors := x, np.array([0]), 1)[0].size == 0
    assert rows.rank(vectors * 0, np.array([0]), 1)[0].size == 0
