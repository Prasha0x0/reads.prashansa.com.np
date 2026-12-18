from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import polars as pl
import pytest
from tokenizers import Tokenizer, models, pre_tokenizers, processors

from pustak import t1
from pustak.mood import browser_encode


def tokenizer():
    words = ("[UNK]", "rare", "unused", "rain", "[SEP]", "[CLS]", "[PAD]")
    vocab = {s: i for i, s in enumerate(words)}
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


def test_build_refuses_bad_cosine_before_publishing(tmp_path, monkeypatch):
    tok = tokenizer()
    meta = metadata(tok)
    meta["first_attn_norm"] = False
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

    class Teacher:
        tokenizer = SimpleNamespace(backend_tokenizer=tok, pad_token="[PAD]", unk_token="[UNK]")

        def __getitem__(self, index):
            return SimpleNamespace(auto_model=model)

        def encode(self, texts, **kwargs):
            return np.zeros((len(texts), 8), np.float32)

    monkeypatch.setattr(t1, "work_text", lambda row: row["title"])
    monkeypatch.setattr("pustak.query._calibration_texts", lambda rows: ["rain"])
    site = tmp_path / "site"
    with pytest.raises(ValueError, match="cosine"):
        t1.build(Teacher(), pl.DataFrame({"title": ["rain"]}), site, 8)
    assert not (site / "query.json").exists()
