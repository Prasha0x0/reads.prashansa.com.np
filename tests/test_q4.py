from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import polars as pl
import pytest

from pustak.mood import browser_encode, project
from pustak.q3 import exclusions, fit_table
from pustak.q4 import aligned_rows, build_q4, mixed_corpus, prose_examples
from pustak.query import encode_static, export_query_files, query_dir
from pustak.queryset import QUERY_SCHEMA


def _inputs():
    n = 20
    cat = pl.DataFrame({
        "id": range(n),
        "subjects": [["Poetry" if i == 0 else f"topic {i}"] for i in range(n)],
        "genres": [["verse"]] * n,
        "title": [f"A door {i}" for i in range(n)],
        "description": [
            "Words coming only from the judged book." if i == 0 else
            f"Quiet paths reach the valley number {i}. Poems about ＰＯＥＴＲＹ."
            for i in range(n)
        ],
    })
    subjects = pl.DataFrame([("Poetry set in Rome", "en", [0])], schema=QUERY_SCHEMA, orient="row")
    hand = pl.DataFrame([("secret rivers", "en", [1])], schema=QUERY_SCHEMA, orient="row")
    return cat, subjects, hand


def test_mixed_corpus_reserves_phrases_and_source_books():
    cat, subjects, hand = _inputs()
    source = prose_examples(cat, subjects, hand)
    assert set(source.values()).isdisjoint({0, 1})
    assert any("valley" in text for text in source)
    train, topics, prose, added = mixed_corpus(cat, subjects, hand)
    assert added > 0 and topics and prose
    reserved = pl.DataFrame(
        [(p, "en", []) for p in topics + prose], schema=QUERY_SCHEMA, orient="row",
    )
    books, permitted = exclusions(subjects, hand, reserved)
    assert all(permitted(text) and books.isdisjoint(ids) for text, ids in train.items())
    _, allowed_dev = exclusions(subjects, hand)
    assert all(allowed_dev(t) for t in topics + prose)
    assert query_dir("open", "mood", "q4") != query_dir("open", "mood", "q3")


def test_affine_initialization_transfers_to_an_unseen_token():
    lexicon = np.array([[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1]], dtype="f4")
    targets = np.array([[0, 1], [-1, 0], [0, -1], [1, 0]], dtype="f4")
    rows = aligned_rows(lexicon, [[i] for i in range(4)], targets)
    np.testing.assert_allclose(project(rows[4:], None)[0], [-2**-0.5, 2**-0.5], atol=1e-5)


def test_selection_can_restore_the_initial_table():
    torch = pytest.importorskip("torch")
    initial = np.eye(2, dtype="f4")
    observed = []

    def validate(epoch, table):
        observed.append(epoch)
        return -epoch

    threads = torch.get_num_threads()
    try:
        torch.set_num_threads(1)
        result = fit_table(
            [[0], [1]], 2, initial[::-1].copy(), [[], []], initial, None,
            epochs=12, initial_rows=initial, validate=validate,
        )
    finally:
        torch.set_num_threads(threads)
    assert observed == [0, 3, 6]
    np.testing.assert_array_equal(result, initial)


def test_q4_build_and_browser_export(tmp_path, monkeypatch):
    torch = pytest.importorskip("torch")
    tk = pytest.importorskip("tokenizers")
    pytest.importorskip("safetensors.numpy")
    cat, subjects, hand = _inputs()
    words = ["[UNK]", "topic", "door", "paths", "valley", "verse", "about", "the"]
    base = tk.Tokenizer(tk.models.WordPiece({w: i for i, w in enumerate(words)}, unk_token="[UNK]"))
    base.normalizer = tk.normalizers.Lowercase()
    base.pre_tokenizer = tk.pre_tokenizers.Whitespace()
    rng = np.random.default_rng(4)
    lex = rng.normal(size=(len(words), 4)).astype("f4")
    teacher = [SimpleNamespace(
        tokenizer=SimpleNamespace(backend_tokenizer=base),
        auto_model=SimpleNamespace(get_input_embeddings=lambda: SimpleNamespace(
            weight=torch.from_numpy(lex),
        )),
    )]
    _, permitted = exclusions(subjects, hand)

    def encode(model, texts, dim):
        assert all(permitted(t) for t in texts)
        values = np.array([[1, len(t) / 40, "topic" in t, "valley" in t] for t in texts], "f4")
        return project(values, None)

    monkeypatch.setattr("pustak.query._teacher_encode", encode)
    out = tmp_path / "q4"
    books = project(rng.normal(size=(cat.height, 4)).astype("f4"), None)
    threads = torch.get_num_threads()
    try:
        torch.set_num_threads(1)
        stats = build_q4(
            cat, books, subjects, hand, None, teacher, out,
            {"source": {"vectors": "mood"}, "judgements": "fixture"},
        )
    finally:
        torch.set_num_threads(threads)
    assert stats["training_texts"] > 0 and stats["dev_cosines"]
    site = out / "site"
    export_query_files(out, site)
    texts = ["Quiet paths", "topic verse", ""]
    actual = browser_encode(site, texts, 4)
    np.testing.assert_allclose(
        np.stack([actual[t] for t in texts]), encode_static(out, texts), atol=1e-6,
    )
