from __future__ import annotations

import polars as pl
import pytest

from pustak.resolve import KEYS, build_index, goodbooks_isbn, normalize_isbn, resolve_books


@pytest.mark.parametrize(("raw", "expected"), [
    ('="0439023483"', "9780439023481"),
    ("439023483", "9780439023481"),
    ("0-8044-2957-x", "9780804429573"),
    ("80442957X", "9780804429573"),
    ("978-0-439-02348-1", "9780439023481"),
    ("979-10-90636-07-1", "9791090636071"),
    ("043902348X", None),
    ("9780439023482", None),
    ("4006381333931", None),
    ("9.78043902348e+12", None),
    ('=""', None),
    ("123", None),
    (None, None),
])
def test_normalize_isbn(raw, expected):
    assert normalize_isbn(raw) == expected


@pytest.mark.parametrize(("raw", "expected"), [
    ("0", None), ("000000", None), ("80442957X", None),
    ("080442957X", "9780804429573"), ("439023483", "9780439023481"),
])
def test_goodbooks_padding(raw, expected):
    assert goodbooks_isbn(raw) == expected


@pytest.fixture
def index(tmp_path):
    ol = tmp_path / "ol"
    ol.mkdir()
    tables = {
        "works": {
            "work": ["OL1W", "OL2W", "OL3W", "OL4W"],
            "title": ["The Way of Kings", "Shared", "Shared", "No author"],
            "author_keys": [["OL1A"], ["OL1A"], ["OL1A"], []],
        },
        "authors": {"author": ["OL1A"], "name": ["Brandon Sanderson"]},
        "editions": {
            "edition": ["OL1M", "OL2M", "OL3M", "OL4M", "OL5M"],
            "work": ["OL1W", "OL2W", "OL9W", "OL3W", "OL404W"],
            "isbn10": [["0439023483"], [], ["0439023483"], [], []],
            "isbn13": [[], ["9780804429573"], [], [], ["9791090636071"]],
            "goodreads": [["111"], ["222"], [], ["111"], []],
        },
        "redirects": {"src": ["OL9W", "OL8W"], "dst": ["OL8W", "OL2W"]},
        "wikidata": {
            "ol_ids": [["OL9W", "OL1A"], ["OL3W"], ["OL1A"]],
            "gr_work_ids": [["999"], ["333"], ["author-only"]],
            "isbn13": [[], ["9780306406157"], []],
        },
    }
    for name, data in tables.items():
        pl.DataFrame(data).write_parquet(ol / f"{name}.parquet")
    out = tmp_path / "index"
    result = build_index(ol, out)
    for key in KEYS:
        assert getattr(result, key) == out / "base" / f"{key}.parquet"
        assert pl.read_parquet_schema(getattr(result, key)).names() == [key, "work"]
    return result


def test_index_is_reused(index, tmp_path):
    before = {key: getattr(index, key).stat().st_mtime_ns for key in KEYS}
    again = build_index(tmp_path / "ol", tmp_path / "index")
    assert again.conflicts == index.conflicts
    assert {key: getattr(again, key).stat().st_mtime_ns for key in KEYS} == before


def test_index_conflicts_and_canonical_works(index):
    assert index.conflicts == {"isbn13": 1, "gr_book": 1, "gr_work": 0, "title_author": 1}
    assert dict(pl.read_parquet(index.isbn13).iter_rows()) == {
        "9780439023481": "OL2W", "9780804429573": "OL2W", "9780306406157": "OL3W",
    }
    assert dict(pl.read_parquet(index.gr_book).iter_rows()) == {"111": "OL1W", "222": "OL2W"}
    assert dict(pl.read_parquet(index.gr_work).iter_rows()) == {"999": "OL2W", "333": "OL3W"}
    assert dict(pl.read_parquet(index.title_author).iter_rows()) == {
        "way of kings|brandon sanderson": "OL1W"
    }


def test_resolve_order_and_report(index):
    books = pl.DataFrame({
        "src_id": ["repeat", "g", "w", "repeat", "unmatched", "majority", "tie"],
        "isbns": [
            ["439023483"], ["9791090636071"], [], None, [],
            ["9780306406157", "0439023483", "080442957X"], ["9780306406157", "0439023483"],
        ],
        "gr_book_ids": [["111"], ["absent", "111", "222"], None, [], [], [], []],
        "gr_work_id": ["333", "999", "999", None, "author-only", None, None],
        "title": ["The Way of Kings", None, None, "The Way of Kings (The Stormlight Archive, #1)",
                  "Shared", None, None],
        "author": ["Brandon Sanderson", None, None, "Sanderson, Brandon",
                   "Brandon Sanderson", None, None],
    })
    matches, report = resolve_books(books, index, source="fixture")
    assert matches.columns == ["src_id", "work", "how"]
    assert matches.rows() == [
        ("repeat", "OL2W", "isbn"), ("g", "OL1W", "goodreads"), ("w", "OL2W", "wikidata"),
        ("repeat", "OL1W", "title_author"), ("unmatched", None, None),
        ("majority", "OL2W", "isbn"), ("tie", "OL2W", "isbn"),
    ]
    assert report.to_dict() == {
        "source": "fixture", "rows_in": 7, "rows_matched": 6, "by_isbn": 3,
        "by_goodreads_id": 1, "by_wikidata": 1, "by_title_author": 1, "dropped": 1,
    }
    empty, report = resolve_books(books.head(0), index)
    assert empty.schema == matches.schema
    assert report.rows_in == report.rows_matched == report.dropped == 0
