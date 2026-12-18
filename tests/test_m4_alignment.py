from __future__ import annotations

from collections import Counter

import numpy as np
import pytest

tokenizers = pytest.importorskip("tokenizers")
Tokenizer, models = tokenizers.Tokenizer, tokenizers.models

from pustak.query import (
    SHIPPED_VARIANT,
    VARIANTS,
    _fit_map,
    _normalize,
    _prune_tokenizer,
    _run_config,
)


def test_alignment_transfers_to_token_rows():
    table = np.eye(2, dtype=np.float32)
    rotation = np.array([[0, 1], [-1, 0]], dtype=np.float32)
    texts = ["a", "b", "ab", "aab"]

    def encode(rows, batch):
        return _normalize(np.stack([rows[[ord(c) - ord("a") for c in s]].mean(0) for s in batch]))

    transform = _fit_map(
        lambda batch: encode(table, batch), lambda batch: encode(rotation, batch), texts, 2, 2
    )
    test = ["abb", "aaaa", "bbba"]
    pred = encode(table @ transform, test)
    assert np.min(np.sum(pred * encode(rotation, test), axis=1)) > 0.97


def test_pruning_retains_ancestors_and_row_identity():
    import json

    vocab = {t: i for i, t in enumerate(("a", "b", "c", "bc", "ab", "abc", "[UNK]"))}
    base = Tokenizer(models.BPE(vocab, [("a", "b"), ("ab", "c"), ("b", "c")], unk_token="[UNK]"))
    tokenizer, rows, _ = _prune_tokenizer(
        json.loads(base.to_str()), base, Counter({vocab["abc"]: 9, vocab["bc"]: 8}), 6, r"[a-z]+"
    )
    assert tokenizer.encode("abc").tokens == ["abc"]
    assert tokenizer.token_to_id("bc") is None
    for token, new_id in tokenizer.get_vocab().items():
        assert rows[new_id] == vocab[token]


def test_only_shipped_evaluations_are_marked():
    source = {"vectors": "finetuned"}
    for track in ("open", "goodreads"):
        for model in (*VARIANTS, "teacher"):
            config = _run_config(source, track, model, "finetuned", queries="subject-en")
            assert config["track"] == track
            assert config["shipped"] is (model == SHIPPED_VARIANT)
        assert not _run_config(source, track, SHIPPED_VARIANT, "base", queries="subject-en")["shipped"]
        assert not _run_config(
            source, track, SHIPPED_VARIANT, "finetuned", stage="build"
        )["shipped"]
