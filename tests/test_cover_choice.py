from __future__ import annotations

import json
from functools import partial

import polars as pl

from pustak import catalogue
from pustak.export import Writer, _export_catalogue, _shared


def test_choose_covers(tmp_path, monkeypatch):
    monkeypatch.setattr(
        catalogue, "start_run", partial(catalogue.start_run, runs_dir=tmp_path / "runs")
    )
    ol = tmp_path / "ol"
    ol.mkdir()
    cat = pl.DataFrame({
        "id": list(range(9)), "work": list("ABCDEFGHI"),
        "cover_id": [10, 20, 30, 40, -1, None, 70, 80, None],
    })
    cat.reverse().write_parquet(tmp_path / "catalogue.parquet")
    pl.DataFrame({
        "work": ["D", "E", "F"], "covers": [[1, 40], [-1, 0, None], [-1, 61]],
    }).write_parquet(ol / "works.parquet")
    pl.DataFrame({"src": ["old-A"], "dst": ["A"]}).write_parquet(ol / "redirects.parquet")
    editions = pl.DataFrame([
        ("A", "1", ["fre"], [10], "2025"),
        ("A", "2", ["fre"], [10], "2023"),
        ("old-A", "3", ["hin", "eng"], [11], "1967"),
        ("B", "4", ["eng"], [21], "1960"),
        ("B", "5", [], [21], "1970"),
        ("B", "6", ["eng"], [22, 22, 22], "2025"),
        ("C", "7", ["eng"], [0, -4], "2025"),
        ("C", "8", ["fre"], [30], "Oct 12, 1999"),
        ("C", "9", None, [31], "July 2, 2022"),
        ("C", "10", [], [32], "undated"),
        ("G", "11", ["eng"], [70, 69], None),
        ("H", "12", ["eng"], [83, 81], "2001-01-01"),
        ("outside", "13", ["eng"], [999], "2026"),
    ], schema=["work", "edition", "langs", "covers", "publish_date"], orient="row")
    editions.write_parquet(ol / "editions.parquet")

    exported = _export_catalogue(tmp_path)
    cache = pl.read_parquet(tmp_path / "covers-choice.parquet")
    assert cache.columns == ["id", "cover_id", "source"]
    assert cache.sort("id").rows() == [
        (0, 11, "english_edition"), (1, 21, "english_edition"), (2, 31, "edition"),
        (3, 40, "catalogue"), (4, None, "missing"), (5, 61, "work"),
        (6, 70, "english_edition"), (7, 81, "english_edition"), (8, None, "missing"),
    ]
    assert exported.select("id", "cover_id").equals(cache.sort("id").select("id", "cover_id"))
    assert pl.read_parquet(tmp_path / "catalogue.parquet").equals(cat.reverse())

    def unexpected_rebuild(*args):
        raise AssertionError("Second export rebuilt the cover cache")

    monkeypatch.setattr(catalogue, "choose_covers", unexpected_rebuild)
    assert _export_catalogue(tmp_path).equals(exported)


def test_cached_cover_in_exported_row(tmp_path, inputs):
    from pustak import paths

    proc = paths.PROC
    cat = pl.read_parquet(proc / "catalogue.parquet").sort("id")
    override = 90000001
    cat.head(1).select(
        "id", pl.lit(override, dtype=pl.Int64).alias("cover_id"),
        pl.lit("edition").alias("source"),
    ).write_parquet(proc / "covers-choice.parquet")
    expected = Writer(tmp_path / "before", "shared")
    actual = Writer(tmp_path / "after", "shared")
    _shared(expected, cat)
    _shared(actual, _export_catalogue(proc))

    def rows(writer: Writer) -> list:
        path = writer.root / writer.groups["catalogue"][0]["path"]
        return json.loads(path.read_bytes())

    original = rows(expected)
    original[0][5] = override
    assert rows(actual) == original
