from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import polars as pl
import pytest
from tokenizers import Tokenizer, models, pre_tokenizers, processors

from pustak import t1
from pustak.mood import browser_encode


def tokenizer(extra_words: int = 0):
    words = ("[UNK]", "rare", "unused", "rain", "[SEP]", "[CLS]", "[PAD]")
    vocab = {s: i for i, s in enumerate(words)}
    vocab.update({f"word{i}": len(words) + i for i in range(extra_words)})
    tok = Tokenizer(models.WordLevel(vocab, "[UNK]"))
    tok.add_special_tokens(["[CLS]", "[SEP]", "[PAD]", "[UNK]"])
    tok.pre_tokenizer = pre_tokenizers.Whitespace()
    tok.post_processor = processors.TemplateProcessing(
        single="[CLS] $A [SEP]", special_tokens=[("[CLS]", 5), ("[SEP]", 4)]
    )
    return tok


def metadata(tok):
    return {
        "encoder_kind": "t1", "vocab": tok.get_vocab_size(), "dim": 8, "layers": 2,
        "intermediate": 12, "heads": 2, "eps": 1e-5, "rope_theta": 160000,
        "normalize": True, "pooling": "mean", "max_length": 64, "first_attn_norm": False,
        **{
            f"{key}_id": tok.token_to_id(f"[{key.upper()}]")
            for key in ("unk", "cls", "sep", "pad")
        },
    }


def test_prune_remaps_boundaries_and_keeps_query_tokens(monkeypatch):
    monkeypatch.setattr(t1, "work_text", lambda row: row["title"])
    original = tokenizer()
    cat = pl.DataFrame({"title": ["rain rain"]})
    tok, old, _ = t1.prune(original, cat, ["rare"], budget=6)
    assert tok.token_to_id("unused") is None
    assert tok.token_to_id("[PAD]") is not None
    assert tok.token_to_id("rare") is not None
    assert [old[i] for i in tok.encode("rain rare").ids] == original.encode("rain rare").ids


def test_numpy_and_node_agree_for_all_layers(tmp_path, monkeypatch):
    monkeypatch.setattr(t1, "work_text", lambda row: row["title"])
    original = tokenizer()
    tok, old, _ = t1.prune(original, pl.DataFrame({"title": ["rain rain"]}), ["rare"], budget=6)
    meta = metadata(tok)
    rng = np.random.default_rng(91)
    weights = {
        name: rng.normal(1 if len(shape) == 1 else 0, 0.32, shape).astype(np.float32)
        for name, shape in t1.shapes(meta)
    }
    emb = rng.normal(size=(original.get_vocab_size(), meta["dim"])).astype(np.float32)
    meta = t1.write_model(tmp_path, meta, tok, emb[old], weights.__getitem__)
    packed = t1.read_model(tmp_path, meta)
    tok = Tokenizer.from_file(str(tmp_path / meta["files"]["tokenizer"]))
    tok.enable_truncation(max_length=64)

    assert tok.token_to_id("unused") is None
    unknown_ids = [meta["cls_id"], tok.token_to_id("rain"), meta["unk_id"], meta["sep_id"]]
    for text in ("rain unknown", "rain unused", "rain [UNK]"):
        assert tok.encode(text).ids == unknown_ids

    texts = ["", "rain rare", "rain unknown", "rain unused", "rain [UNK]", "rare rain " * 40]
    actual = browser_encode(tmp_path, texts, meta["dim"])
    for text in texts:
        reference = t1.forward(meta, packed, tok.encode(text).ids)
        assert np.dot(actual[text], reference) > 1 - 1e-4
        np.testing.assert_allclose(actual[text], reference, atol=2e-5)


def test_embedding_parts_preserve_rows_in_python_and_node(tmp_path, monkeypatch):
    tok = tokenizer(extra_words=2048)
    meta = metadata(tok) | {"dim": 32, "layers": 1}
    monkeypatch.setattr(t1.wire, "LIMIT", 50_000)
    rng = np.random.default_rng(17)
    emb = rng.normal(size=(meta["vocab"], meta["dim"])).astype(np.float32)
    weights = {
        key: np.ones(shape, np.float32) if len(shape) == 1 else np.zeros(shape, np.float32)
        for key, shape in t1.shapes(meta)
    }
    meta = t1.write_model(tmp_path, meta, tok, emb, weights.__getitem__)
    assert "emb-1" in meta["files"]
    assert all((tmp_path / name).stat().st_size < t1.wire.LIMIT for name in meta["files"].values())
    packed = t1.read_model(tmp_path, meta)
    q, scales = t1._quantize(emb)
    np.testing.assert_array_equal(packed["embedding"], q * scales.astype(np.float32)[:, None])
    first = meta["emb_shard_rows"]
    text = " ".join(tok.id_to_token(i) for i in (first - 1, first, len(emb) - 1))
    actual = browser_encode(tmp_path, [text], meta["dim"])[text]
    np.testing.assert_allclose(actual, t1.forward(meta, packed, tok.encode(text).ids), atol=2e-5)


@pytest.mark.parametrize("bad_backbone", [False, True])
def test_build_gates_identical_ids_and_measures_original_teacher(tmp_path, monkeypatch, bad_backbone):
    tok = tokenizer()
    meta = metadata(tok)
    rng = np.random.default_rng(5)
    state = {
        name + ".weight": rng.normal(size=shape).astype(np.float32)
        for name, shape in t1.shapes(meta)
    }
    state["embeddings.tok_embeddings.weight"] = rng.normal(
        size=(meta["vocab"], meta["dim"])
    ).astype(np.float32)

    class Tensor:
        def __init__(self, array):
            self.array = array

        def __getitem__(self, key):
            return Tensor(self.array[key])

        def float(self):
            return self

        def numpy(self):
            return self.array

    cfg = SimpleNamespace(
        model_type="modernbert", hidden_size=8, intermediate_size=12, num_hidden_layers=2,
        num_attention_heads=2, norm_eps=1e-5, global_rope_theta=160000, local_rope_theta=160000,
        hidden_activation="gelu", local_attention=128,
    )
    model = SimpleNamespace(
        config=cfg, layers=[SimpleNamespace(attn_norm=object())], named_parameters=lambda: [],
        state_dict=lambda: {key: Tensor(value) for key, value in state.items()},
    )
    unit = np.eye(8, dtype=np.float32)[0]

    class Teacher:
        tokenizer = SimpleNamespace(backend_tokenizer=tok, pad_token="[PAD]", unk_token="[UNK]")

        def __getitem__(self, index):
            return SimpleNamespace(auto_model=model)

        def encode(self, texts, **kwargs):
            return np.stack([unit if text == "rain" or bad_backbone else -unit for text in texts])

    def backbone(received_model, mapped):
        assert received_model is model
        # Five rows leave room for the four special tokens and "rain".
        assert sorted(mapped) == [[5, 0, 4], [5, 3, 4]]
        return np.stack([-unit if bad_backbone and ids[1] == 0 else unit for ids in mapped])

    monkeypatch.setattr(t1, "work_text", lambda row: row["title"])
    monkeypatch.setattr("pustak.query._calibration_texts", lambda rows: ["rain", "rare"])
    monkeypatch.setattr(t1, "_backbone_vectors", backbone)
    monkeypatch.setattr(t1, "forward", lambda meta, weights, ids: unit)
    site = tmp_path / "site"
    cat = pl.DataFrame({"title": ["rain rain"]})
    if bad_backbone:
        with pytest.raises(ValueError, match="backbone cosine"):
            t1.build(Teacher(), cat, site, 8, vocab_budget=5)
        assert not (site / "query.json").exists()
    else:
        built, stats = t1.build(Teacher(), cat, site, 8, vocab_budget=5)
        assert (site / "query.json").is_file()
        assert built["vocab"] == built["vocab_budget"] == 5
        assert stats["check_texts"] == 2
        assert stats["tokenizer_id_match_rate"] == 0.5
        assert stats["packed_backbone_cosine"] == stats["min_packed_backbone_cosine"] == 1
        assert stats["packed_teacher_cosine"] == 0
        assert stats["min_packed_teacher_cosine"] == -1
