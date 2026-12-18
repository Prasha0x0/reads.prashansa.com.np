from __future__ import annotations

import os

import numpy as np
import polars as pl
import pytest
from scipy.sparse import csr_matrix

from pustak import paths
from pustak.cf import save_S
from pustak.export import json_bytes

ISBN = 9780385353311


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    if os.environ.get("PUSTAK_SLOW") == "1":
        return
    skip = pytest.mark.skip(reason="needs PUSTAK_SLOW=1")
    for item in items:
        if item.get_closest_marker("slow") is not None:
            item.add_marker(skip)


@pytest.fixture
def inputs(tmp_path, monkeypatch):
    """Small export inputs for both versions: 72 works, 128-wide vectors, one query encoder each."""
    for attr in ("ART", "PROC", "RUNS", "CONFIG"):
        folder = tmp_path / attr.lower()
        folder.mkdir()
        monkeypatch.setattr(paths, attr, folder)
    n = 72
    cat = pl.DataFrame({
        "id": list(range(n)), "work": [f"OL{i}W" for i in range(n)],
        "title": ["River" if i < 2 else f"Story {i}" for i in range(n)],
        "authors": [["A. Rai"] if i < 2 or i >= 68 else [f"Writer {chr(65 + i % 19)}"]
                    for i in range(n)],
        "year": [1930, 2016] * (n // 2),
        "cover_id": [None] * n, "langs": [["nep"]] * n,
        "subjects": [["Rivers"] if i % 5 == 0 else ["Valleys of NEPAL"] for i in range(n)],
        "wikipedia_en": [None] * n, "description": ["A river."] * n,
        "isbn13": [[str(ISBN)]] + [[] for _ in range(n - 1)],
        "goodreads_ids": [[65]] + [[] for _ in range(n - 1)],
        "south_asian": [True] * n, "pop_readlog": list(range(n)),
        "pop_already_read": list(reversed(range(n))), "pop_ratings": [1] * n,
        "pop_lists": [0] * n, "pop_ucsd": list(reversed(range(n))),
    })
    cat.reverse().write_parquet(paths.PROC / "catalogue.parquet")
    for name in ("vectors", "map", "bandit"):
        (paths.ART / name).mkdir()
    options = {}
    labels = {}
    for seed, track in enumerate(("open", "goodreads")):
        rng = np.random.default_rng(seed)
        v = rng.normal(size=(n, 128)).astype(np.float32)
        v[:, 64:] *= 5
        v /= np.linalg.norm(v, axis=1, keepdims=True)
        np.save(paths.ART / "vectors" / f"{track}-finetuned.npy", v)
        bandit = paths.ART / "bandit"
        np.save(bandit / f"{track}-pca64.npy", np.eye(64, 128, dtype=np.float32))
        np.save(bandit / f"{track}-pca64-mean.npy", v.mean(axis=0))
        np.savez(
            paths.ART / "map" / f"{track}.npz", coords=np.zeros((n, 2), np.uint16),
            cluster=np.zeros(n, np.uint16),
        )
        labels[track] = [{"id": 0, "label": "Rivers", "terms": ["Rivers"], "center": [0, 0]}]
        ids = np.arange(n)
        matrix = csr_matrix((rng.uniform(0.1, 1, n), (ids, (ids + 1) % n)), shape=(n, n))
        save_S(paths.ART / "cf" / f"{track}-rp3beta-k1.npz", matrix)
        site = paths.ART / "query" / f"{track}-q1-40k/site"
        site.mkdir(parents=True)
        files = {"tokenizer": "tokenizer.json", "emb": "emb.bin", "scale": "scale.bin"}
        (site / files["emb"]).write_bytes(v[:2].astype("i1").tobytes())
        (site / files["scale"]).write_bytes(np.ones(2, "<f2").tobytes())
        (site / files["tokenizer"]).write_bytes(json_bytes({
            "version": "1.0", "model": {
                "type": "WordLevel", "vocab": {"[UNK]": 0, "river": 1}, "unk_token": "[UNK]",
            },
        }))
        (site / "query.json").write_bytes(json_bytes({
            "vocab": 2, "dim": 128, "normalize": True, "files": files,
        }))
        options[track] = {"params": {
            "cf": "rp3beta", "dim": 128, "k_neigh": 1, "w_cf": 0.4,
            "w_txt": 0.5, "w_pop": 0.1, "w_gems": 0.25,
        }}
    (paths.ART / "map/labels.json").write_bytes(json_bytes(labels))
    return options
