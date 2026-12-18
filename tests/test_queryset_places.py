from __future__ import annotations

from pathlib import Path

import polars as pl

from pustak.queryset import with_places


def test_with_places_joins_by_work(tmp_path: Path) -> None:
    works = tmp_path / "works.parquet"
    pl.DataFrame({
        "work": ["OL1W", "OL2W", "OL2W", "OL9W"],
        "subject_places": [["Japan"], ["Paris"], ["London"], ["Nowhere"]],
    }).write_parquet(works)
    cat = pl.DataFrame({"id": [0, 1, 2], "work": ["OL1W", "OL2W", "OL3W"]})
    joined = with_places(cat, works).sort("id")
    assert joined["subject_places"].to_list() == [["Japan"], ["London"], None]
    assert with_places(joined, works) is joined
    assert with_places(cat, tmp_path / "missing.parquet") is cat
