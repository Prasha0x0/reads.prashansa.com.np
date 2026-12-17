from __future__ import annotations

import os
import struct
import zlib
from pathlib import Path

import numpy as np
import polars as pl
import pytest

from pustak.layout import map_layout, render_png, trustworthiness_score


def _catalogue(n: int) -> pl.DataFrame:
    return pl.DataFrame({
        "id": np.arange(n),
        "genres": [["General", f"Genre {i}"] for i in range(n)],
        "subjects": [[" ", f"Subject {i}"] for i in range(n)],
    }).reverse()


def test_coords_fill_uint16_range() -> None:
    vecs = np.random.default_rng(8).normal(size=(90, 7)).astype(np.float32)
    cat = _catalogue(len(vecs))
    coords, cluster, _ = map_layout(vecs, "alt", seed=42, cat=cat)
    assert coords.shape == (len(vecs), 2)
    assert cluster.shape == (len(vecs),)
    assert coords.dtype == cluster.dtype == np.uint16
    np.testing.assert_array_equal(coords.min(axis=0), [0, 0])
    np.testing.assert_array_equal(coords.max(axis=0), [65535, 65535])
    repeated, _, _ = map_layout(vecs, "alt", seed=42, cat=cat)
    np.testing.assert_array_equal(repeated, coords)
    quality = trustworthiness_score(vecs, coords, n=29, seed=3)
    assert 0 <= quality <= 1
    assert quality == trustworthiness_score(vecs, coords, n=29, seed=3)


def test_labels_have_no_empty_strings() -> None:
    vecs = np.random.default_rng(4).normal(size=(100, 5))
    cat = _catalogue(len(vecs))
    _, cluster, labels = map_layout(vecs, "alt", cat=cat)
    for item in labels:
        assert item["label"].strip()
        assert 1 <= len(item["terms"]) <= 3
        assert all(term.strip() and term != "General" for term in item["terms"])
        assert item["terms"][0].startswith("Genre ")
        for term in item["terms"]:
            book = int(term.split()[-1])
            assert cluster[book] == item["id"]
        assert len(item["center"]) == 2

    blank = cat.with_columns(pl.lit(None).alias("genres"), pl.lit(None).alias("subjects"))
    _, _, fallback = map_layout(vecs[:1], "alt", cat=blank.filter(pl.col("id") == 0))
    assert fallback[0]["label"] == "Cluster 0"


def test_png_writer_valid_header(tmp_path: Path) -> None:
    coords = np.array([[0, 0], [65535, 65535]], dtype=np.uint16)
    path = tmp_path / "preview" / "map.png"
    render_png(coords, np.array([0, 1], dtype=np.uint16), path)
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    offset = 8
    chunks = {}
    while offset < len(data):
        length = struct.unpack_from(">I", data, offset)[0]
        kind = data[offset + 4:offset + 8]
        body = data[offset + 8:offset + 8 + length]
        checksum = struct.unpack_from(">I", data, offset + 8 + length)[0]
        assert checksum == zlib.crc32(kind + body)
        chunks[kind] = body
        offset += 12 + length
    assert struct.unpack(">IIBBBBB", chunks[b"IHDR"]) == (1024, 1024, 8, 0, 0, 0, 0)
    assert chunks[b"IEND"] == b""
    raster = np.frombuffer(zlib.decompress(chunks[b"IDAT"]), dtype=np.uint8).reshape(1024, 1025)
    assert not np.any(raster[:, 0])
    assert raster[-1, 1] < 255 and raster[0, -1] < 255
    assert np.count_nonzero(raster[:, 1:] < 255) == 2


@pytest.mark.slow
@pytest.mark.skipif(os.getenv("PUSTAK_SLOW") != "1", reason="Set PUSTAK_SLOW=1 to run UMAP")
def test_umap_layout() -> None:
    vecs = np.random.default_rng(9).normal(size=(64, 8)).astype(np.float32)
    coords, cluster, labels = map_layout(vecs, "umap", seed=1, cat=_catalogue(len(vecs)))
    assert coords.shape == (len(vecs), 2)
    assert len(labels) == len(np.unique(cluster))
    np.testing.assert_array_equal(np.ptp(coords, axis=0), [65535, 65535])
