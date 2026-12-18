from __future__ import annotations

import os
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import polars as pl
import pytest
from scipy import sparse

from pustak.encoder import (
    EncoderConfig,
    dequantize,
    embed,
    make_pairs,
    mine_hard_negatives,
    quantize_int8,
    train_encoder,
)
from pustak.text import work_text


def _split(matrix: list[list[int]], users: int, cold: tuple = ()) -> SimpleNamespace:
    return SimpleNamespace(
        train=sparse.csr_matrix(matrix, dtype=np.float32),
        train_user_rows=users,
        basket_rows=len(matrix) - users,
        cold_items=np.asarray(cold, dtype=np.int32),
    )


def test_pairs_exclude_cold_items() -> None:
    split = _split(
        [
            [5, 4, 3, 2, 5, -1],
            [4, 5, 0, 0, 0, 0],
            [0, 0, 1, 1, 1, 0],
        ],
        users=2, cold=(4,),
    )
    raw = pl.DataFrame({"basket": [77, 77], "item": [0, 4]})
    pairs = make_pairs(split, raw, EncoderConfig())
    assert pairs.schema == {"anchor": pl.Int32, "positive": pl.Int32, "weight": pl.Float32}
    assert pairs.select("anchor", "positive").rows() == [(0, 1), (2, 3)]
    np.testing.assert_allclose(pairs["weight"].to_numpy(), [0.5, 0.5])


def test_pairs_cap_per_user() -> None:
    split = _split(
        [[5] * 12 + [0] * 12, [0] * 12 + [4] * 12],
        users=2,
    )
    pairs = make_pairs(split, None, EncoderConfig(max_pairs_per_user=5))
    assert pairs.filter(pl.col("positive") < 12).height == 5
    assert pairs.filter(pl.col("anchor") >= 12).height == 5
    assert pairs.height == 10
    assert (pairs["anchor"] < pairs["positive"]).all()
    assert pairs.unique(["anchor", "positive"]).height == pairs.height


def test_quantize_roundtrip_cosine() -> None:
    rng = np.random.default_rng(42)
    v = rng.normal(size=(32, 128)).astype(np.float32)
    v /= np.linalg.norm(v, axis=1, keepdims=True)
    v[0] = 0
    q, scale = quantize_int8(v)
    assert q.dtype == np.int8
    assert scale.dtype == np.float16
    np.testing.assert_array_equal(scale, (np.max(np.abs(v), axis=1) / 127).astype(np.float16))
    restored = dequantize(q, scale)
    assert restored.dtype == np.float32
    assert np.all(restored[0] == 0)
    cosine = (restored[1:] * v[1:]).sum(axis=1) / np.linalg.norm(restored[1:], axis=1)
    assert np.min(cosine) >= 0.99


def test_work_text_template_stable() -> None:
    row = {
        "title": "River Birds", "subtitle": "Field Notes", "authors": ["M. Rai", "K. Sen"],
        "series": "Wetlands", "year": 1997, "genres": ["Nature"],
        "subjects": ["Birds", "Rivers"], "description": "A winter survey.",
    }
    assert work_text(row) == (
        "Title: River Birds: Field Notes\n"
        "By: M. Rai, K. Sen\n"
        "Series: Wetlands\n"
        "Year: 1997\n"
        "Genres: Nature, Birds, Rivers\n\n"
        "A winter survey."
    )


def test_make_pairs_deterministic() -> None:
    split = _split([[5] * 200], users=1)
    cfg = EncoderConfig(max_pairs_per_user=32, max_pairs=17, seed=123)
    pairs = make_pairs(split, None, cfg)
    assert pairs.height == 17
    assert make_pairs(split, None, cfg).equals(pairs)
    assert not make_pairs(split, None, EncoderConfig(max_pairs=17, seed=124)).equals(pairs)


def test_hard_negative_filter_same_author() -> None:
    pytest.importorskip("torch")
    # Items 0 and 4 have three shared readers, even after limiting the pair frame.
    split = _split([[5, 5, 4, 4, 4, 0]] * 3 + [[0, 0, 0, 0, 0, 5]], users=4)
    cat = pl.DataFrame({
        "id": list(range(6)), "title": [str(i) for i in range(6)],
        "author_keys": [["A"], [], ["B", "A"], [], [], []],
        "series": ["One", None, None, "one", None, None],
    })
    pairs = make_pairs(split, None, EncoderConfig()).filter(
        (pl.col("anchor") == 0) & (pl.col("positive") == 1)
    )

    class TinyModel:
        def __init__(self) -> None:
            self.vectors = np.random.default_rng(19).normal(size=(6, 8)).astype(np.float32)

        def get_sentence_embedding_dimension(self) -> int:
            return self.vectors.shape[1]

        def encode(self, texts: list[str], **kwargs: object) -> np.ndarray:
            return self.vectors[[int(text.splitlines()[0].removeprefix("Title: ")) for text in texts]]

    model = TinyModel()
    def negatives(threshold: int, exclude_author: bool) -> set[int]:
        result = mine_hard_negatives(
            model, pairs, cat, split=split, max_shared_readers=threshold,
            exclude_same_author=exclude_author,
        )
        return set(result["negative"].to_list())

    assert negatives(2, True) == {5}
    assert negatives(3, True) == {4, 5}
    assert negatives(3, False) == {2, 4, 5}


@pytest.mark.slow
@pytest.mark.skipif(os.environ.get("PUSTAK_SLOW") != "1", reason="Set PUSTAK_SLOW=1 to train")
def test_train_embed_local_model(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "")
    monkeypatch.setenv("HF_HUB_OFFLINE", "1")
    monkeypatch.setenv("HF_DATASETS_OFFLINE", "1")
    import torch
    from sentence_transformers import SentenceTransformer, models

    torch.manual_seed(23)
    names = ["reed", "rush", "elm", "ash", "birch", "fir", "oak", "yew"]
    bow = models.BoW(names)
    model = SentenceTransformer(
        modules=[bow, models.Dense(in_features=len(names), out_features=8)], device="cpu"
    )
    base = tmp_path / "base"
    model.save_pretrained(str(base), create_model_card=False)
    split = _split(np.repeat(np.eye(4, dtype=np.int32), 2, axis=1) * 5, users=4)
    cat = pl.DataFrame({
        "id": range(8), "title": names, "series": [None] * 8, "author_keys": [[]] * 8,
    })
    cfg = EncoderConfig(batch_size=2, epochs=2, hard_negatives=True, seed=23)
    out = tmp_path / "trained"
    assert train_encoder(str(base), make_pairs(split, None, cfg), cat, cfg, out) == out
    assert list(out.rglob("*.safetensors"))
    vectors = embed(out, cat.reverse(), 4, batch=2)
    assert vectors.shape == (8, 4)
    assert vectors.dtype == np.float32
    np.testing.assert_allclose(np.linalg.norm(vectors, axis=1), 1, atol=1e-5)
    np.testing.assert_allclose(vectors, embed(out, cat, 4, batch=2), atol=1e-6)
