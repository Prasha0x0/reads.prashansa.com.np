from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path
from types import ModuleType, SimpleNamespace

import numpy as np
import polars as pl
import pytest

from pustak import query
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


def test_distil_static_prunes_saved_bpe(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    tk = pytest.importorskip("tokenizers")
    tensors = pytest.importorskip("safetensors.numpy")
    tokens = "a b c ab abc bc क ▁ <0x41> <0x42> [UNK]".split()
    vocab = {token: i for i, token in enumerate(tokens)}
    base = tk.Tokenizer(tk.models.BPE(
        vocab, [("a", "b"), ("ab", "c"), ("b", "c")], byte_fallback=True, unk_token="[UNK]",
    ))
    base.normalizer = tk.normalizers.Replace(" ", "▁")
    base.pre_tokenizer = tk.pre_tokenizers.Metaspace()
    base.decoder = tk.decoders.ByteFallback()
    base.add_special_tokens(["[CLS]"])
    base.add_tokens(["<added>"])
    base.post_processor = tk.processors.TemplateProcessing(
        single="[CLS] $A", special_tokens=[("[CLS]", base.token_to_id("[CLS]"))],
    )
    table = np.random.default_rng(4).uniform(1, 2, (base.get_vocab_size(), 4)).astype("f4")
    weights = np.linspace(0.5, 1.5, len(table), dtype="f4")
    calls = []

    def save_pretrained(name: str):
        directory = Path(name)
        directory.mkdir(exist_ok=True)
        base.save(str(directory / "tokenizer.json"))
        tensors.save_file(
            {"embeddings": table, "weights": weights}, str(directory / "model.safetensors")
        )
        (directory / "config.json").write_text('{"normalize": false}', encoding="utf-8")

    def distill(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(save_pretrained=save_pretrained)

    module = ModuleType("model2vec.distill")
    monkeypatch.setattr(module, "distill", distill, raising=False)
    monkeypatch.setitem(sys.modules, "model2vec.distill", module)
    monkeypatch.setattr(query.paths, "PROC", tmp_path)
    texts = ["abc", "abc bc", "bc", "A B", "क", "<added>"]
    pl.DataFrame({"title": texts}).write_parquet(tmp_path / "catalogue.parquet")
    monkeypatch.setattr(query, "work_text", lambda row: row["title"])
    # The alignment step encodes calibration texts with the sentence teacher: use a fixed stand-in.
    monkeypatch.setattr("pustak.encoder._load_model", lambda directory: None)

    def teacher_encode(teacher, batch, dim):
        rows = np.array([[len(t) + 1.0, t.count("a") + 0.5, t.count("b") + 0.25] for t in batch])
        return (rows / np.linalg.norm(rows, axis=1, keepdims=True))[:, :dim].astype("f4")

    monkeypatch.setattr(query, "_teacher_encode", teacher_encode)
    out = tmp_path / "pruned"
    budget = len(table) - 1
    stats = query.distil_static("fixture", budget, 3, out)
    assert calls == [{
        "model_name": "fixture", "vocabulary": None, "pca_dims": None,
        "token_remove_pattern": None, "quantize_to": "float32", "trust_remote_code": True,
    }]
    assert stats == json.loads((out / "vocabulary-counts.json").read_bytes())
    assert stats["vocab"] == budget
    assert (stats["forced_chars"], stats["forced_bytes"], stats["devanagari_tokens"]) == (5, 2, 1)
    assert stats["bytes_int8"] == budget * 3
    assert json.loads((out / "config.json").read_bytes())["normalize"] is True

    tok = tk.Tokenizer.from_file(str(out / "tokenizer.json"))
    saved = json.loads(tok.to_str())
    original = json.loads(base.to_str())
    for key in ("pre_tokenizer", "decoder", "normalizer"):
        assert saved[key] == original[key]
    # Every kept merge stays reachable: its parts and its result are in the pruned vocabulary.
    kept_vocab = saved["model"]["vocab"]
    assert saved["model"]["merges"]
    for left, right in saved["model"]["merges"]:
        assert {left, right, left + right} <= set(kept_vocab)
    assert [m for m in saved["model"]["merges"] if m not in original["model"]["merges"]] == []
    assert tok.token_to_id("abc") is not None
    assert tok.token_to_id("[UNK]") == 0
    assert tok.token_to_id("[CLS]") == 1
    assert tok.encode("abc").ids[0] == 1
    assert tok.encode("[CLS]", add_special_tokens=False).ids == [1]
    assert "".join(tok.encode("abc", add_special_tokens=False).tokens) == "▁abc"
    assert tok.encode("A B", add_special_tokens=False).tokens == ["▁", "<0x41>", "▁", "<0x42>"]
    for encoding in tok.encode_batch(texts):
        assert encoding.ids and all(0 <= i < budget for i in encoding.ids)
        assert tok.token_to_id("[UNK]") not in encoding.ids

    site = tmp_path / "site"
    meta = export_query_files(out, site)
    packed = tensors.load_file(str(out / "model.safetensors"))
    files = meta["files"]
    assert packed["embeddings"].dtype == np.int8
    assert packed["scale"].dtype == np.float16
    assert (site / files["emb"]).read_bytes() == packed["embeddings"].tobytes()
    assert (site / files["scale"]).read_bytes() == packed["scale"].astype("<f2").tobytes()
    ids = [base.token_to_id(tok.id_to_token(i)) for i in range(budget)]
    # Rows are aligned to the teacher before int8 quantisation: each nonzero row uses its full range.
    rows = packed["embeddings"].astype(np.int16)
    assert rows.shape == (budget, 3)
    assert set(np.abs(rows).max(axis=1)) <= {0, 127}
    assert np.all(np.isfinite(packed["scale"].astype(np.float32)))
    np.testing.assert_array_equal(packed["weights"], weights[ids].astype(np.float16))
    assert np.allclose(np.linalg.norm(encode_static(out, texts), axis=1), 1, atol=1e-3)
    # Six catalogue rows leave no held-out check texts, so no verification cosines are written.
    assert stats["check_texts"] == 0
    assert "packed_teacher_cosine" not in stats


@pytest.mark.parametrize("kind", ["WordPiece", "WordLevel", "Unigram"])
def test_prune_non_bpe_models(kind: str):
    tk = pytest.importorskip("tokenizers")
    tokens = ["dead", "a", "[UNK]", "##b" if kind == "WordPiece" else "b"]
    vocab = {token: i for i, token in enumerate(tokens)}
    if kind == "Unigram":
        model = tk.models.Unigram([(t, -float(i)) for i, t in enumerate(tokens)], 2)
    else:
        model = getattr(tk.models, kind)(vocab, unk_token="[UNK]")
    base = tk.Tokenizer(model)
    counts = Counter({1: 5, 3: 2})
    tok, ids, stats = query._prune_tokenizer(
        json.loads(base.to_str()), base, counts, 3, LATIN_DEVANAGARI,
    )
    assert ids == [2, 1, 3]
    assert tok.get_vocab() == {"[UNK]": 0, "a": 1, tokens[3]: 2}
    assert stats["forced_chars"] == stats["forced_bytes"] == 0
    assert tok.encode("unseen").ids == [0]
    if kind == "Unigram":
        saved = json.loads(tok.to_str())["model"]
        assert saved["unk_id"] == 0
        assert saved["vocab"] == [["[UNK]", -2], ["a", -1], ["b", -3]]
    if kind == "WordPiece":
        assert tok.encode("ab").ids == [1, 2]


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
    assert result.columns == ["id", "query", "lang", "relevant_rule", "relevant"] or (
        result.columns == ["id", "query", "lang", "relevant"]
    )
    assert dict(frame.group_by("lang").len().iter_rows()) == {"en": 60, "ne": 20, "hi": 20}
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
    assert result["teacher_recall@50"] == result["teacher_ndcg@20"] == result["overlap@50"] == 1
    assert result["teacher_top50_ndcg@20"] == 1
    assert result["n_queries"] == 1
