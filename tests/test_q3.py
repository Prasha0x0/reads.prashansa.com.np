from __future__ import annotations

import unicodedata
from types import SimpleNamespace

import numpy as np
import polars as pl
import pytest

from pustak.mood import browser_encode
from pustak.q3 import _tokenizer, fit_table, judgement_digest, training_examples
from pustak.query import SHIPPED_VARIANT, encode_static, export_query_files, query_dir
from pustak.queryset import QUERY_SCHEMA, make_subject_queries


def test_training_excludes_judged_books_subject_families_and_title_fragments():
    cat = pl.DataFrame({
        "id": list(range(10)),
        "title": ["River"] * 5 + ["ＲＩＶＥＲ", "New song", "Alpine hills", "Life", "River"],
        "subjects": [["Poetry"]] * 5 + [
            ["ＰＯＥＴＲＹ"], ["Poetry"], ["Geology"], ["Memoirs"], ["Folk song"],
        ],
        "subject_places": [["Japan"]] * 5 + [["Peru"], [], [], [], []],
        "genres": [[]] * 7 + [["Ｒｉｖｅｒ"], [], []],
    })
    split = SimpleNamespace(candidates=np.arange(5))
    frame = make_subject_queries(cat, split, langs=("en",))
    frame = frame.filter(pl.col("query") == "Poetry set in Japan")
    assert frame["relevant"].to_list() == [list(range(5))]
    hand = pl.DataFrame([("River", "en", [8])], schema=QUERY_SCHEMA, orient="row")
    examples = training_examples(cat, frame, hand)
    assert "Geology" in examples and examples["Geology"] == [7]
    assert "Folk song" in examples and examples["Folk song"] == [9]
    for text, ids in examples.items():
        key = unicodedata.normalize("NFKC", text).casefold()
        assert "poetry" not in key and "river" not in key
        assert set(ids).isdisjoint({0, 1, 2, 3, 4, 8})
    assert "Memoirs" not in examples
    assert examples == training_examples(cat.reverse(), frame, hand)
    assert judgement_digest(frame, hand) != judgement_digest(frame.clear(), hand)


def test_q3_updates_token_rows_and_survives_packing(tmp_path):
    torch = pytest.importorskip("torch")
    pytest.importorskip("tokenizers")
    tensors = pytest.importorskip("safetensors.numpy")
    from pustak.encoder import quantize_int8
    from pustak.query import project

    training = ["river", "mountain", "river mountain"]
    tokenizer = _tokenizer(training, 3)
    tokens = [e.ids for e in tokenizer.encode_batch(training, add_special_tokens=False)]
    targets = project(np.array([[1, 0, 0], [0, 1, 0], [1, 1, 0]], dtype="f4"), None)
    projection = (np.zeros(3, dtype="f4"), np.eye(3, dtype="f4")[:2])
    threads = torch.get_num_threads()
    try:
        torch.set_num_threads(1)
        rows = fit_table(
            tokens, tokenizer.get_vocab_size(), targets, [[0], [1], [0, 1]], targets[:2],
            projection, epochs=40, batch_size=3,
        )
    finally:
        torch.set_num_threads(threads)
    np.testing.assert_array_equal(rows[tokenizer.token_to_id("[UNK]")], np.zeros(3))
    tokenizer.save(str(tmp_path / "tokenizer.json"))
    (tmp_path / "config.json").write_text('{"normalize":true}', encoding="utf-8")
    packed, scale = quantize_int8(rows)
    tensors.save_file({"embeddings": packed, "scale": scale}, str(tmp_path / "model.safetensors"))
    site = tmp_path / "site"
    export_query_files(tmp_path, site)
    texts = [*training, "ＲＩＶＥＲ mountain", "雪", ""]
    encoded = browser_encode(site, texts, 3)
    actual = np.stack([encoded[text] for text in texts])
    np.testing.assert_allclose(actual, encode_static(tmp_path, texts), atol=1e-6)
    assert np.min((project(actual[:3], projection) * targets[:, :2]).sum(axis=1)) > 0.95
    np.testing.assert_array_equal(actual[3], actual[2])
    assert not actual[4:].any()


def test_q3_cannot_overwrite_shipped_mood_artifacts():
    assert query_dir("open", "mood", "q3") != query_dir("open", "mood", SHIPPED_VARIANT)
    assert query_dir("open", "mood", "q3") != query_dir("goodreads", "mood", "q3")
