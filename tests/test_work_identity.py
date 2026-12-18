from __future__ import annotations

import json
from pathlib import Path

import polars as pl
import pytest

from pustak import paths
from pustak.export import Writer, _display_overrides, _export_catalogue, _shared


def test_export_work_years(tmp_path: Path) -> None:
    source = pl.DataFrame({
        "id": [4, 3, 2, 1, 0],
        "work": ["E", "D", "C", "B", "A"],
        "year": [None, None, 1940, 1850, 1505],
        "cover_id": [5, 4, 3, 2, 1],
    })
    source.write_parquet(tmp_path / "catalogue.parquet")
    folder = tmp_path / "wikidata"
    folder.mkdir()
    pl.DataFrame({
        "work": ["D", "A", "B", "C"],
        "wd_year": pl.Series([800, -750, 1890, None], dtype=pl.Int16),
    }).write_parquet(folder / "works.parquet")
    exported = _export_catalogue(tmp_path)
    assert exported["work"].to_list() == ["A", "B", "C", "D", "E"]
    assert exported["year"].to_list() == [-750, 1850, 1940, 800, None]
    assert pl.read_parquet(tmp_path / "catalogue.parquet").equals(source)


def test_coauthor_evidence_and_reviewed_credit(tmp_path: Path, inputs) -> None:
    authors = [
        ["Héctor García", "Francesc Miralles", "Editor"],
        ["Francesc Miralles"],
        ["A", "B"],
        ["C", "D"],
        ["E", "F"],
        ["G", "H", "I"],
        ["J"],
    ]
    cat = pl.read_parquet(paths.PROC / "catalogue.parquet").sort("id").head(len(authors))
    cat = cat.with_columns(
        pl.Series("authors", authors),
        pl.Series("author_roles", [
            None, None, ["author", "author"], ["author", "translator"],
            None, ["author", "author", "editor"], None,
        ]),
        pl.lit("River").alias("title"),
    )
    config = tmp_path / "display-overrides.toml"
    config.write_text(
        '[OL6W]\nauthors_en = [" First ", "Second"]\nwhy = "Reviewed both names."\n',
        encoding="utf-8",
    )
    writer = Writer(tmp_path, "shared")
    _shared(writer, cat, config)
    rows = json.loads((tmp_path / writer.groups["catalogue"][0]["path"]).read_bytes())
    assert all(len(row) == 9 for row in rows)
    assert [row[3] for row in rows] == [
        "Héctor García and Francesc Miralles", "Francesc Miralles", "A and B",
        "C", "E", "G", "First and Second",
    ]


@pytest.mark.parametrize("value", ['"A"', "[]", '["A", " "]', '["A", 2]'])
def test_authors_override_requires_names(tmp_path: Path, value: str) -> None:
    config = tmp_path / "display-overrides.toml"
    config.write_text(f'[OL1W]\nauthors_en = {value}\nwhy = "Reviewed."\n', encoding="utf-8")
    with pytest.raises(ValueError, match="authors_en"):
        _display_overrides(config, pl.DataFrame({"work": ["OL1W"]}))
