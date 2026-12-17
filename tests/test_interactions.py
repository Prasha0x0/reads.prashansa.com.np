from __future__ import annotations

import gzip
import json
from datetime import datetime
from pathlib import Path

import duckdb
import polars as pl
import pytest

from pustak import interactions as inter


@pytest.fixture
def cat() -> pl.DataFrame:
    return pl.DataFrame({"work": ["OL1W", "OL2W", "OL3W", "OL4W"], "id": [3, 1, 0, 2]})


def write_resolve(path: Path, source: str, rows: list[tuple]) -> None:
    path.mkdir(exist_ok=True)
    pl.DataFrame(
        rows, schema={"src_id": pl.String, "work": pl.String, "how": pl.String}, orient="row"
    ).write_parquet(path / f"{source}.parquet")


@pytest.fixture
def goodbooks(tmp_path: Path) -> Path:
    directory = tmp_path / "raw" / "goodbooks-10k"
    directory.mkdir(parents=True)
    pl.DataFrame({
        "book_id": [1, 2, 3, 4, 5],
        "isbn": ["0", "439023483", None, None, None],
        "isbn13": [9.78043902348e12] * 5,
        "goodreads_book_id": [11, 12, 13, 14, 15],
        "best_book_id": [21, 12, 13, 14, 15],
        "work_id": [101, 102, 103, 104, 105],
        "title": ["One", "Two", "Three", "Four", "Five"],
        "original_title": ["Original One", " ", "", "", ""],
        "authors": ["First Writer, Second Writer"] * 5,
    }).write_csv(directory / "books.csv")
    (directory / "ratings.csv").write_text(
        "user_id,book_id,rating\n7,5,5\n9,1,1\n7,2,4\n2,3,3\n", encoding="utf-8"
    )
    (directory / "to_read.csv").write_text("user_id,book_id\n7,4\n", encoding="utf-8")
    write_resolve(
        tmp_path / "resolve", "goodbooks",
        [
            ("1", "OL1W", "isbn"), ("2", "OL2W", "isbn"), ("3", "OL3W", "goodreads"),
            ("4", "OL4W", "title_author"), ("5", None, None),
        ],
    )
    return tmp_path


def read_books(root: Path) -> pl.DataFrame:
    return pl.read_csv(root / "raw/goodbooks-10k/books.csv", infer_schema=False)


def test_goodbooks_isbn_from_isbn10_column(goodbooks):
    rows = inter.goodbooks_resolve_input(read_books(goodbooks)).to_dicts()
    assert rows[0] == {
        "src_id": "1", "isbns": [], "gr_book_ids": ["11", "21"], "gr_work_id": "101",
        "title": "Original One", "author": "First Writer",
    }
    assert rows[1]["title"] == "Two"
    assert rows[1]["gr_book_ids"] == ["12"]
    assert rows[1]["isbns"] == ["9780439023481"]
    assert rows[2]["isbns"] == []


def test_goodbooks_work_id_to_wikidata(goodbooks, cat):
    row = inter.goodbooks_resolve_input(read_books(goodbooks)).row(0, named=True)
    p8383 = {"101": "OL3W"}
    resolve = goodbooks / "resolve"
    write_resolve(resolve, "goodbooks", [(row["src_id"], p8383[row["gr_work_id"]], "wikidata")])
    events, report = inter.load_goodbooks(cat, raw=goodbooks / "raw", resolve_dir=resolve)
    assert events["item"].to_list() == [0]
    assert report.by_wikidata == 1
    assert report.dropped == 4


def test_goodbooks_mapping_counts(goodbooks, cat):
    events, report = inter.load_goodbooks(
        cat, raw=goodbooks / "raw", resolve_dir=goodbooks / "resolve"
    )
    assert report.to_dict() == {
        "source": "goodbooks", "rows_in": 5, "rows_matched": 4, "by_isbn": 2,
        "by_goodreads_id": 1, "by_wikidata": 0, "by_title_author": 1, "dropped": 1,
    }
    assert events.schema == {
        "user": pl.Int32, "item": pl.Int32, "rating": pl.Int8,
        "shelf": pl.Enum(["read", "to_read", "current", "dnf"]),
        "ts": pl.Datetime("us"), "seq": pl.Int64,
    }
    assert events.rows() == [
        (9, 3, 1, "read", None, 1), (7, 1, 4, "read", None, 2),
        (2, 0, 3, "read", None, 3), (7, 2, 0, "to_read", None, -1),
    ]


@pytest.fixture
def ol(tmp_path: Path) -> Path:
    directory = tmp_path / "ol"
    directory.mkdir()
    pl.DataFrame({
        "edition": ["OL11M", "OL12M"], "work": ["OL99W", "OL2W"],
    }).write_parquet(directory / "editions.parquet")
    pl.DataFrame({
        "src": ["OL10M", "OL99W", "OL98W"], "dst": ["OL11M", "OL98W", "OL1W"],
    }).write_parquet(directory / "redirects.parquet")
    pl.DataFrame({
        "list_id": ["OL4L", "OL3L", "OL2L", "OL1L", "OL5L"],
        "seeds": [
            ["OL3W", "OL4W"], ["OL2W", "OL12M"], ["OL888W", "OL2W"],
            ["OL10M", "OL2W", "OL1W"], [],
        ],
    }).write_parquet(directory / "lists.parquet")
    return directory


def test_list_edition_seeds_mapped_to_works(ol, cat):
    baskets, report = inter.load_ol_lists(cat, ol_dir=ol)
    assert baskets.schema == {"basket": pl.Int32, "item": pl.Int32}
    assert baskets.rows() == [(0, 1), (0, 3), (1, 0), (1, 2)]
    assert report == {"lists_in": 5, "seeds_in": 9, "edition_seeds_mapped": 2, "baskets_kept": 2}
    (ol.parent / "index").mkdir()
    pl.DataFrame({"work": ["OL1W"], "kept": ["OL4W"]}).write_parquet(
        ol.parent / "index/merged.parquet"
    )
    baskets, _ = inter.load_ol_lists(cat.filter(pl.col("work") != "OL1W"), ol_dir=ol)
    assert baskets.rows() == [(0, 1), (0, 2), (1, 0), (1, 2)]


def test_lists_drop_owner(ol, cat):
    lists_file = ol / "lists.parquet"
    lists = pl.read_parquet(lists_file)
    lists.with_columns(
        pl.concat_str(pl.lit("/people/fixture/lists/"), pl.col("list_id")).alias("key")
    ).write_parquet(lists_file)
    baskets, report = inter.load_ol_lists(cat, ol_dir=ol)
    assert baskets.columns == ["basket", "item"]
    assert "/people/" not in json.dumps([baskets.to_dicts(), report])


@pytest.fixture
def ucsd(tmp_path: Path) -> Path:
    directory = tmp_path / "raw/ucsd-interactions-dated"
    directory.mkdir(parents=True)
    early = "Tue Oct 17 09:40:11 -0700 2017"
    late = "Wed Oct 18 01:40:11 +0200 2017"
    base = {
        "user_id": "zz", "book_id": "10", "rating": 0, "is_read": False,
        "date_added": early, "date_updated": early,
        "read_at": "Sun Oct 17 09:40:11 -0700 2010", "started_at": "",
        "review_text_incomplete": "private fixture text",
    }
    rows = [
        base | {"rating": 1, "date_updated": late, "date_added": "invalid"},
        base | {"rating": 5},
        base | {"user_id": "aa", "book_id": "20", "started_at": early},
        base | {"book_id": "20", "date_added": late, "date_updated": ""},
        base | {"user_id": "aa", "book_id": "10", "is_read": True, "date_added": late},
        base | {"book_id": "30"}, base | {"book_id": "40"},
        base | {"book_id": "50", "date_added": "invalid", "date_updated": ""},
    ]
    with gzip.open(directory / inter._UCSD_FILE, "wt", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row) + "\n")
    write_resolve(
        tmp_path / "resolve", "ucsd",
        [("10", "OL1W", "isbn"), ("20", "OL2W", "goodreads"), ("30", "OL777W", "wikidata")],
    )
    return tmp_path


def test_ucsd_dedup_keeps_latest(ucsd, cat):
    with duckdb.connect() as con:
        con.execute("SET TimeZone='America/New_York'")
        events, report = inter.load_ucsd(
            cat, raw=ucsd / "raw", resolve_dir=ucsd / "resolve", con=con
        )
        assert con.execute("SELECT 1").fetchone() == (1,)
    early = datetime(2017, 10, 17, 16, 40, 11)
    late = datetime(2017, 10, 17, 23, 40, 11)
    assert events.columns == ["user", "item", "rating", "shelf", "ts", "seq"]
    assert events.rows() == [
        (0, 1, 0, "current", early, 1), (0, 3, 0, "read", early, 2),
        (1, 1, 0, "to_read", late, 3), (1, 3, 1, "read", late, 4),
    ]
    assert (report.rows_in, report.rows_matched, report.dropped) == (6, 4, 2)
    assert (report.by_isbn, report.by_goodreads_id, report.by_wikidata) == (2, 2, 0)


def test_negative_shelves(goodbooks, cat):
    rows, _ = inter.load_goodbooks(cat, raw=goodbooks / "raw", resolve_dir=goodbooks / "resolve")
    negative = rows.filter(pl.col("rating") == 1)
    assert negative.select("rating", "shelf").rows() == [(1, "read")]
    dnf = negative.lazy().with_columns(pl.lit("dnf").alias("shelf"), pl.lit(0).alias("rating"))
    assert inter._typed(dnf).collect().select("rating", "shelf").rows() == [(0, "dnf")]


def test_ucsd_resolve_input():
    books = pl.DataFrame({
        "book_id": ["51"], "work_id": ["87"], "isbn": ["0439023483"],
        "isbn13": ["9780439023481"], "title_without_series": [""], "title": ["A title"],
        "authors": [[{"author_id": "8", "role": ""}]],
    })
    assert inter.ucsd_resolve_input(books).to_dicts() == [{
        "src_id": "51", "isbns": ["9780439023481", "0439023483"], "gr_book_ids": ["51"],
        "gr_work_id": "87", "title": "A title", "author": None,
    }]


def setup_cli(root, cat, monkeypatch):
    cat.write_parquet(root / "catalogue.parquet")
    monkeypatch.setattr(inter, "PROC", root)

    def path(name, file=None):
        return root / "raw" / name / (file or inter._UCSD_FILE)

    monkeypatch.setattr(inter, "raw_path", path)
    metrics = {}

    class Run:
        def log(self, **values):
            metrics.update(values)

        def finish(self):
            metrics["finished"] = True

    monkeypatch.setattr(inter, "start_run", lambda *args: Run())
    return metrics


def test_cli_goodreads_counts_bad_dates(ucsd, cat, monkeypatch):
    metrics = setup_cli(ucsd, cat, monkeypatch)
    books = inter.raw_path("ucsd-books")
    books.parent.mkdir()
    books.touch()
    assert inter.cli_interactions(["--track", "goodreads"]) == 0
    assert metrics["finished"]
    assert metrics["raw_rows"] == 8
    assert metrics["invalid_dates"] == metrics["duplicate_rows"] == 1
    assert (metrics["users"], metrics["items"], metrics["rows"]) == (2, 2, 4)
    assert metrics["rating_histogram"] == {"0": 3, "1": 1}
    assert metrics["by_shelf"] == {"read": 2, "current": 1, "to_read": 1}
    assert metrics["match_report"] == json.loads((ucsd / "match-ucsd.json").read_text("utf-8"))
    rows = pl.read_parquet(ucsd / "interactions-goodreads.parquet")
    assert rows.schema["shelf"] == pl.Enum(["read", "to_read", "current", "dnf"])
    assert rows.height == 4


def test_cli_raw_order_and_optional_track(goodbooks, ol, cat, monkeypatch, capsys):
    setup_cli(goodbooks, cat, monkeypatch)
    raw = goodbooks / "raw/goodbooks-10k"
    (raw / "ratings.csv").write_text(
        "user_id,book_id,rating\n1,1,5\n2,5,3\n1,5,5\n2,2,4\n", encoding="utf-8"
    )
    (raw / "to_read.csv").write_text("user_id,book_id\n1,1\n1,1\n", encoding="utf-8")
    with pytest.warns(UserWarning, match="Missing Goodreads input"):
        assert inter.cli_interactions([]) == 0
    order = json.loads((goodbooks / "order-open.json").read_text("utf-8"))
    assert order == {
        "runs": 4, "users": 2, "runs_per_user": 2, "nondecreasing_share": pytest.approx(2 / 3),
        "order_checked": True,
    }
    events = pl.read_parquet(goodbooks / "interactions-open.parquet")
    # Both sides of a possible cut remain available. The rating wins within a common side.
    pair = events.filter(pl.col("user") == 1).sort("seq")
    assert pair.select("seq", "rating").rows() == [(-1, 0), (0, 5)]
    assert inter.cli_interactions(["--track", "goodreads"]) == 1
    assert "Missing Goodreads input" in capsys.readouterr().err
