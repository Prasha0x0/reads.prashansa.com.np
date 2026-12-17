from __future__ import annotations

import gzip
import json

import duckdb
import polars as pl
import pytest
from polars.testing import assert_frame_equal

from pustak import catalogue as cat
from pustak import resolve, wikidata


def test_selection_order():
    pool = pl.DataFrame({
        "work": list("abcdefghij"),
        "title_len": [0] + [1] * 8 + [0],
        "goodbooks": [True, True] + [False] * 8,
        "south_asian": [False, False, True, True] + [False] * 6,
        "has_metadata": [False, False, True] + [False] * 7,
        "pop_lists": [0, 0, 0, 0, 3, 5, 1, 0, 0, 6],
        "pop_ucsd": [0, 0, 0, 0, 1, 2, 0, 0, 0, 3],
        "pop_ratings": [0, 0, 0, 0, 0, 2, 0, 0, 0, 9],
        "pop_readlog": [0] * 10,
    })
    cfg = cat.CatalogueConfig(n_target=6, south_asian_cap=1)
    assert cat.select_works(pool, cfg)["work"].to_list() == list("abcfeg")
    assert cat.select_works(pool.reverse(), cfg)["work"].to_list() == list("abcfeg")
    cfg.n_target = 1
    with pytest.raises(ValueError, match="goodbooks.*n_target"):
        cat.select_works(pool, cfg)


def test_catalogue_build(tmp_path, monkeypatch):
    ol = tmp_path / "ol"
    ol.mkdir()
    keys = [f"OL{i:02}W" for i in range(1, 13)]
    works = pl.DataFrame({
        "work": keys,
        "title": [None, "Ｒiver ", "river", "River", "River", "River", "River"]
        + [f"Other {i}" for i in range(5)],
        "subtitle": [None, "Volume 1", " volume  1", "Volume 2", "(Cycle, #1)", "(Cycle, #2)",
                     "Volume 1"] + [None] * 5,
        "author_keys": [["old", "missing"], ["old"], ["new"], ["new"], ["new"], ["new"], ["other"]]
        + [[]] * 5,
        "subjects": [["Nepal"]] + [[]] * 11, "subject_places": [[]] * 12,
        "description": ["<p></p>"] + [None] * 11, "covers": [[-1]] + [[]] * 11,
        "first_publish_date": ["unknown"] * 12,
    }).with_columns(pl.col("subject_places").cast(cat.STRINGS))
    works.write_parquet(ol / "works.parquet")
    pl.DataFrame({"author": ["new", "other"], "name": ["Name", "Name"]}).write_parquet(
        ol / "authors.parquet"
    )
    pl.DataFrame({"src": ["old", "OL90W"], "dst": ["new", keys[0]]}).write_parquet(
        ol / "redirects.parquet"
    )
    editions = pl.DataFrame({
        "edition": ["OL1M", "OL2M", "OL3M", "OL4M"], "work": [keys[0], keys[0], keys[1], keys[2]],
        "isbn10": [["0439023483"], [], ["0439023483"], []],
        "isbn13": [[], ["9780439023481"], [], []],
        "goodreads": [["102"], ["103"], ["103"], ["333"]],
        "langs": [["eng"], ["nep"], [], []], "covers": [[-1, 42], [10], [], []],
        "publish_date": ["1999", "1990", None, None],
    })
    editions.write_parquet(ol / "editions.parquet")
    for name in ("ratings", "readlog"):
        pl.DataFrame(schema={"work": pl.String}).write_parquet(ol / f"{name}.parquet")
    pl.DataFrame(schema={"list_id": pl.String, "seeds": cat.STRINGS}).write_parquet(
        ol / "lists.parquet"
    )
    pl.DataFrame({
        "qid": ["Q1"], "ol_ids": [["OL90W"]], "gr_work_ids": [["201"]],
        "isbn13": [["9780306406158"]], "genres": [["Q3"]], "series": [["Q4"]],
        "enwiki": ["River"],
    }).write_parquet(ol / "wikidata.parquet")
    csv = tmp_path / "books.csv"
    csv.write_text(
        "book_id,goodreads_book_id,best_book_id,work_id,isbn,authors,original_title,title\n"
        "1,102,104,202,0,Name,Fallback,Other title\n"
        "2,333,333,203,,Name,,River\n", encoding="utf-8",
    )
    restricted = tmp_path / "ucsd-books.gz"
    with gzip.open(restricted, "wt", encoding="utf-8") as stream:
        stream.write(json.dumps({"book_id": "999", "isbn": "439023483", "work_id": "888"}) + "\n")
    paths = {"goodbooks-10k": csv, "ucsd-books": restricted}
    monkeypatch.setattr(cat.fetch, "raw_path", lambda name, *args: paths.get(name, tmp_path / name))
    monkeypatch.setattr(wikidata, "genre_labels", lambda items: pl.DataFrame({
        "qid": ["Q3", "Q4"], "lang": ["en", "en"], "label": ["Adventure", "Cycle"],
    }))
    logs = {}

    class Run:
        def log(self, **metrics):
            logs.update(metrics)

        def save_table(self, name, df):
            logs[name] = df

        def finish(self):
            pass

    monkeypatch.setattr(cat, "start_run", lambda *args, **kwargs: Run())
    out = tmp_path / "catalogue.parquet"
    with pytest.warns(UserWarning, match="interactions are absent"):
        stats = cat.build_catalogue(
            cat.CatalogueConfig(n_target=10), ol_dir=ol, out=out, resolve_dir=tmp_path / "resolve"
        )
    frame = pl.read_parquet(out)
    assert frame.schema == cat.SCHEMA
    assert stats.n == 10
    assert stats.invalid_covers == 2
    assert stats.markup_only_descriptions == 1
    assert stats.duplicates_merged == 1
    row = frame.filter(pl.col("work") == keys[0]).row(0, named=True)
    assert row["title"] == "Fallback"
    assert row["authors"] == ["Name", ""]
    assert row["author_keys"] == ["new", "missing"]
    assert row["cover_id"] == 42
    assert row["year"] == 1990
    assert row["langs"] == ["eng", "nep"]
    assert row["isbn13"] == ["9780439023481"]
    assert row["goodreads_ids"] == [102, 103, 104]
    assert row["goodreads_work_ids"] == [201, 202]
    assert (row["wikidata"], row["genres"], row["series"]) == ("Q1", ["Adventure"], "Cycle")
    assert frame["work"].to_list() == [keys[0], keys[2], *keys[3:11]]
    assert logs["merged"].rows() == [(keys[1], keys[2])]
    assert dict(pl.read_parquet(tmp_path / "index/gr_book.parquet").iter_rows())["333"] == keys[2]
    assert pl.read_parquet(tmp_path / "resolve/ucsd.parquet").rows() == [("999", keys[0], "isbn")]
    assert frame["isbn13"].explode().drop_nulls().to_list() == ["9780439023481"]
    assert 999 not in frame["goodreads_ids"].explode().drop_nulls().to_list()


def test_remap_lookup_and_source(tmp_path):
    merged = pl.DataFrame({"work": ["old"], "kept": ["kept"]})
    with duckdb.connect() as db:
        db.register("merged_keys", merged)
        for key in (*resolve.KEYS, "src_id"):
            db.register("input_rows", pl.DataFrame({key: ["a", "b"], "work": ["old", "other"]}))
            path = tmp_path / f"{key}.parquet"
            cat._remap(db, "input_rows", path)
            assert dict(pl.read_parquet(path).iter_rows()) == {"a": "kept", "b": "other"}


def test_goodbooks_resolver_input(tmp_path):
    csv = tmp_path / "books.csv"
    csv.write_text(
        "book_id,goodreads_book_id,best_book_id,work_id,isbn,isbn13,authors,original_title,title\n"
        '1,501,501,999,439023483,9.78e12,"A, B",,River\n',
        encoding="utf-8",
    )
    assert cat._goodbooks(csv).rows() == [("1", ["9780439023481"], ["501"], "999", "River", "A")]


def test_enrich_year_precedence_and_subjects(tmp_path, monkeypatch):
    works = ["OL3W", "OL1W", "OL4W", "OL2W"]
    original = pl.DataFrame({
        "work": works,
        "id": pl.Series([24, 3, 19, 7], dtype=pl.Int32),
        "title": ["Pride and Prejudice", "Animal Farm", "Other work", "Ancient work"],
        "year": pl.Series([1853, 1997, 1969, None], dtype=pl.Int16),
        "subjects": [
            ["PR4034", "Fiction, Romance, Historical, Regency", "romance"],
            ["MAGOS"], ["FICTION / Contemporary Women"], None,
        ],
        "goodreads_work_ids": pl.Series([[]] * 4, dtype=cat.IDS),
        "isbn13": pl.Series([[]] * 4, dtype=cat.STRINGS),
    })
    path = tmp_path / "catalogue.parquet"
    original.write_parquet(path)
    mapping = tmp_path / "resolve"
    mapping.mkdir()
    pl.DataFrame({
        "src_id": ["7", "2", "1", "9", "6", "4"],
        "work": [works[1], works[0], works[0], works[3], works[2], None],
    }).write_parquet(mapping / "goodbooks.parquet")
    books = tmp_path / "books.csv"
    books.write_text(
        "book_id,original_publication_year\n"
        "1,1820\n2,1813.0\n4,1\n6,2031\n7,\n9,-400.0\n", encoding="utf-8",
    )

    def raw_path(source, name):
        assert (source, name) == ("goodbooks-10k", "books.csv")
        return books

    items = pl.DataFrame([
        (works[1], "Q1", [], [], [], [], None, 1945),
        (works[0], "Q2", [], [], [], [], None, 1811),
    ], schema=wikidata.WORK_SCHEMA, orient="row")
    tables = {}

    class Run:
        def log(self, **metrics):
            pass

        def save_table(self, name, df):
            tables[name] = df

        def finish(self):
            pass

    monkeypatch.setattr(cat, "PROC", tmp_path)
    monkeypatch.setattr(cat.fetch, "raw_path", raw_path)
    monkeypatch.setattr(cat, "start_run", lambda *args: Run())
    monkeypatch.setattr(wikidata, "work_items", lambda keys, pairs: items)
    monkeypatch.setattr(
        wikidata, "genre_labels", lambda ids: pl.DataFrame(schema=wikidata.LABEL_SCHEMA)
    )
    cat.enrich_catalogue(path)
    result = pl.read_parquet(path)
    assert_frame_equal(result.select("work", "id", "title"), original.select("work", "id", "title"))
    assert result["year"].dtype == pl.Int16
    assert result["year"].to_list() == [1813, 1945, 1969, None]
    assert result["subjects"].to_list() == [
        ["Fiction", "Romance", "Historical", "Regency"], ["Magos"], ["Contemporary women"], [],
    ]
    assert tables["year_source"].select("source", "count").rows() == [
        ("goodbooks", 1), ("missing", 1), ("ol", 1), ("wikidata", 1),
    ]
    assert set(result.columns) == set(original.columns) | {
        "wikidata", "wikipedia_en", "genre_qids", "genres", "series",
    }
