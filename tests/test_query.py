from __future__ import annotations

import json
import re
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import polars as pl
import pytest

from pustak.query import LATIN_DEVANAGARI, encode_static, evaluate_queries, export_query_files
from pustak.queryset import load_handwritten, make_subject_queries, resolve_rules


@pytest.mark.parametrize("normalize,weighted", [(True, False), (False, True), (True, True)])
def test_static_encoder_matches_reference(tmp_path: Path, normalize: bool, weighted: bool):
    tokenizers = pytest.importorskip("tokenizers")
    safetensors = pytest.importorskip("safetensors.numpy")
    tokens = "[UNK] a slow mystery in the mountains river कथा .".split()
    vocab = {token: i for i, token in enumerate(tokens)}
    tok = tokenizers.Tokenizer(tokenizers.models.WordPiece(vocab, unk_token="[UNK]"))
    tok.pre_tokenizer = tokenizers.pre_tokenizers.Whitespace()
    tok.save(str(tmp_path / "tokenizer.json"))
    table = np.random.default_rng(9).normal(size=(10, 8)).astype(np.float32)
    tensors = {"embeddings": table}
    weights = np.linspace(0.2, 2.0, 10, dtype=np.float32)
    if weighted:
        tensors["weights"] = weights
    safetensors.save_file(tensors, str(tmp_path / "model.safetensors"))
    (tmp_path / "config.json").write_text(json.dumps({"normalize": normalize}), encoding="utf-8")
    rows = table[1:7]
    if weighted:
        rows = rows * weights[1:7, None]
    expected = rows.mean(axis=0)
    if normalize:
        expected /= np.linalg.norm(expected)
    got = encode_static(tmp_path, ["a slow mystery in the mountains", "", "unseen"])
    np.testing.assert_allclose(got[0], expected, atol=1e-6)
    np.testing.assert_array_equal(got[1:], np.zeros((2, 8)))
    assert got.dtype == np.float32
    out = tmp_path / "site"
    meta = export_query_files(tmp_path, out)
    assert json.loads((out / "query.json").read_bytes()) == meta
    assert (meta["vocab"], meta["dim"], meta["normalize"]) == (10, 8, normalize)
    files = meta["files"]
    quant = np.fromfile(out / files["emb"], dtype="i1").reshape(10, 8)
    scale = np.fromfile(out / files["scale"], dtype="<f2")
    np.testing.assert_allclose(quant * scale.astype(np.float32)[:, None], table, atol=0.02)
    assert ("weights" in files) == weighted


def test_subject_queries_exclude_query_words_from_title():
    cat = pl.DataFrame({
        "id": list(range(9)),
        "title": ["The Detective-Fiction Reader", *(["Side street"] * 8)],
        "subjects": [["Detective fiction"]] * 9,
        "subject_places": [["Japan"]] * 7 + [[], ["Japan"]],
        "genre_qids": [["Q1"]] * 9,
    })
    split = SimpleNamespace(candidates=np.arange(8, dtype=np.int32))
    labels = pl.DataFrame({
        "qid": ["Q1"] * 3, "lang": ["en", "ne", "hi"], "label": ["Crime", "कथा", "कहानी"],
    })
    queries = make_subject_queries(cat, split, labels=labels)
    found = {(lang, query): items for query, lang, items in queries.iter_rows()}
    assert found == {
        ("en", "Detective fiction"): list(range(1, 8)),
        ("en", "Detective fiction set in Japan"): list(range(7)),
        ("ne", "कथा"): list(range(8)),
        ("hi", "कहानी"): list(range(8)),
    }
    assert queries.schema["relevant"] == pl.List(pl.Int32)
    split.candidates = np.arange(5, dtype=np.int32)
    assert "Detective fiction" not in make_subject_queries(cat, split, labels=labels)["query"]


def test_handwritten_csv_schema():
    frame = load_handwritten()
    assert frame.columns == ["id", "query", "lang", "relevant_rule"]
    assert dict(frame.group_by("lang").len().iter_rows()) == {"en": 60, "ne": 20, "hi": 20}
    assert frame["id"].n_unique() == 100
    cat = pl.DataFrame({
        "id": [17, 4, 8], "subjects": [["Detective stories"], ["Detectives"], ["Poetry"]],
        "subject_places": [["Japan"], ["London"], ["Japan"]], "genre_qids": [["Q24925"], [], []],
    })
    result = resolve_rules(cat, frame)
    assert result.columns == ["id", "query", "lang", "relevant"]
    for key in ["en02", "en60"]:
        assert result.filter(pl.col("id") == key)["relevant"].to_list() == [[17]]
    assert result.filter(pl.col("id") == "en12")["relevant"].to_list() == [[]]


def test_keep_pattern_devanagari():
    keep = re.compile(LATIN_DEVANAGARI).fullmatch
    assert all(keep(t) for t in ["##गाउँ", "▁किताबें", "Čapek", "ça", "42!", "[CLS]", "#"])
    assert all(not keep(t) for t in ["कथा猫", "▁猫", "हवा हवा", "π", "×", "🙂", ""])


def test_teacher_overlap_and_candidate_ids():
    vecs = np.asarray([[1, 0], [1, 0], [0, 1], [-1, 0]], dtype=np.float32)
    frame = pl.DataFrame({"query": ["story"], "relevant": [[2]]})
    result = evaluate_queries(
        lambda texts: np.array([[1, 0]]), vecs, frame, k=(1, 50),
        teacher_fn=lambda texts: np.array([[0, 1]]), candidates=np.array([2, 1]),
    )
    assert result["recall@1"] == 0
    assert result["recall@50"] == result["teacher_recall@50"] == result["overlap@50"] == 1
    assert result["teacher_ndcg@20"] == 1
    assert result["n_queries"] == 1
