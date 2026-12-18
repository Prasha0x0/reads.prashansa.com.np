from __future__ import annotations

from pathlib import Path

import numpy as np
import polars as pl
import pytest
from tokenizers import Tokenizer, models, pre_tokenizers, processors

from pustak import t1
from pustak.mood import browser_encode


def _tokenizer() -> Tokenizer:
    words = ["[UNK]", "a", "b", "c", "d", "cd", "ab", "abc", "[CLS]", "[SEP]", "[PAD]"]
    vocab = {word: i for i, word in enumerate(words)}
    tok = Tokenizer(models.BPE(vocab, [("c", "d"), ("a", "b"), ("ab", "c")], unk_token="[UNK]"))
    tok.add_special_tokens(["[CLS]", "[SEP]", "[PAD]", "[UNK]"])
    tok.pre_tokenizer = pre_tokenizers.WhitespaceSplit()
    tok.post_processor = processors.TemplateProcessing(
        single="[CLS] $A [SEP]", special_tokens=[("[CLS]", 8), ("[SEP]", 9)]
    )
    return tok


def test_bpe_prune_preserves_merge_operands_and_special_rows(monkeypatch):
    original = _tokenizer()
    monkeypatch.setattr(t1, "work_text", lambda row: row["title"])
    compact, old, _ = t1.prune(original, pl.DataFrame({"title": ["abc"]}), [], budget=10)
    assert compact.token_to_id("cd") is None
    assert compact.token_to_id("ab") is not None
    assert compact.token_to_id("[CLS]") != original.token_to_id("[CLS]")
    for text in ("", "abc", "a abc ab", "[PAD] abc"):
        assert [old[i] for i in compact.encode(text).ids] == original.encode(text).ids


def test_packed_numpy_and_node_against_modernbert(tmp_path: Path, monkeypatch):
    torch = pytest.importorskip("torch")
    transformers = pytest.importorskip("transformers")
    original = _tokenizer()
    texts = ["", "abc", "abc ab a", "a [PAD] abc", "b unknown", "ab a abc " * 24]
    config = transformers.ModernBertConfig(
        vocab_size=original.get_vocab_size(),
        hidden_size=24,
        num_hidden_layers=4,
        num_attention_heads=3,
        intermediate_size=40,
        max_position_embeddings=128,
        local_attention=128,
        layer_types=["full_attention", "sliding_attention"] * 2,
        rope_parameters={
            kind: {"rope_type": "default", "rope_theta": 160000.0}
            for kind in ("full_attention", "sliding_attention")
        },
        attention_bias=False,
        mlp_bias=False,
        norm_bias=False,
        hidden_activation="gelu",
        norm_eps=1e-5,
        pad_token_id=original.token_to_id("[PAD]"),
        cls_token_id=original.token_to_id("[CLS]"),
        sep_token_id=original.token_to_id("[SEP]"),
        bos_token_id=original.token_to_id("[CLS]"),
        eos_token_id=original.token_to_id("[SEP]"),
        attn_implementation="eager",
    )
    with torch.random.fork_rng(devices=[]):
        torch.manual_seed(918)
        model = transformers.ModernBertModel(config).float().eval()
        # Exercise attention and the gated MLP even at this small hidden size.
        with torch.no_grad():
            for module in model.modules():
                if isinstance(module, torch.nn.Linear):
                    module.weight.normal_(std=0.7 / np.sqrt(module.in_features))
                elif isinstance(module, torch.nn.LayerNorm):
                    module.weight.uniform_(0.75, 1.25)

    monkeypatch.setattr(t1, "work_text", lambda row: row["title"])
    compact, old, _ = t1.prune(original, pl.DataFrame({"title": ["abc"]}), texts, budget=10)
    meta = {
        "encoder_kind": "t1", "vocab": len(old), "dim": config.hidden_size,
        "layers": config.num_hidden_layers, "intermediate": config.intermediate_size,
        "heads": config.num_attention_heads, "eps": config.norm_eps,
        "rope_theta": t1._rope_thetas(config)[0], "normalize": True, "pooling": "mean",
        "max_length": 64, "first_attn_norm": False,
        **{f"{k}_id": compact.token_to_id(f"[{k.upper()}]") for k in ("unk", "cls", "sep", "pad")},
    }
    state = model.state_dict()
    meta = t1.write_model(
        tmp_path, meta, compact, state["embeddings.tok_embeddings.weight"][old].numpy(),
        lambda key: state[key + ".weight"].numpy(),
    )
    packed = t1.read_model(tmp_path, meta)
    compact = Tokenizer.from_file(str(tmp_path / meta["files"]["tokenizer"]))
    compact.enable_truncation(max_length=64)
    original.enable_truncation(max_length=64)
    original.enable_padding(pad_id=config.pad_token_id, pad_token="[PAD]")
    batch = original.encode_batch(texts)
    ids = torch.tensor([e.ids for e in batch])
    mask = torch.tensor([e.attention_mask for e in batch])
    with torch.inference_mode():
        hidden = model(input_ids=ids, attention_mask=mask).last_hidden_state
        means = (hidden * mask.unsqueeze(-1)).sum(dim=1) / mask.sum(dim=1, keepdim=True)
        reference = torch.nn.functional.normalize(means, dim=-1).numpy()

    node = browser_encode(tmp_path, texts, meta["dim"])
    for i, text in enumerate(texts):
        seq = compact.encode(text).ids
        assert [old[t] for t in seq] == ids[i][mask[i].bool()].tolist()
        for vector in (t1.forward(meta, packed, seq), node[text]):
            length = np.linalg.norm(vector)
            np.testing.assert_allclose(length, 1.0, atol=2e-6)
            assert np.dot(reference[i], vector) / length > 0.999, text
