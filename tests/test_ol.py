from __future__ import annotations

import csv
import gzip
import json
from datetime import date
from pathlib import Path

import polars as pl
import pytest

from pustak import ol
from pustak.ol import follow_redirects, short_key, stage_dumps


def record(kind: str, key: str, **fields: object) -> str:
    body = json.dumps({"key": key, **fields}, ensure_ascii=False)
    return f"/type/{kind}\t{key}\t1\t2026-11-30T12:00:00\t{body}"


@pytest.fixture(autouse=True)
def pins(monkeypatch):
    monkeypatch.setattr(ol, "raw_path", lambda source: Path(f"{source}-pinned.txt.gz"))


def dump(raw: Path, source: str, *lines: str) -> Path:
    folder = raw / f"ol-{source}"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"ol-{source}-pinned.txt.gz"
    with gzip.open(path, "wt", encoding="utf-8", newline="") as stream:
        stream.write("\n".join(lines) + "\n")
    return path


def test_stage_all_tables(tmp_path, caplog):
    raw, out = tmp_path / "raw", tmp_path / "proc"
    roles = [
        {"type": "/type/author_role", "author": {"key": "/authors/OL1A"}},
        {"type": {"key": "/type/author_role"}, "author": {"key": "/authors/OL2A"}},
    ]
    dump(
        raw, "works",
        record(
            "work", "/works/OL1W", title="First", subtitle="One", authors=roles,
            subjects=["Books"], subject_places=["Nepal"], description="Plain",
            covers=[-1, 24], first_publish_date="May 1998",
        ),
        record("work", "/works/OL2W", description={"type": "/type/text", "value": "Nested"}),
        "/type/work\t/works/OL3W\t1\ttime\t{bad",
        "too\tfew",
    )
    dump(
        raw, "editions",
        record(
            "edition", "/books/OL3M", works=[
                {}, {"key": "/books/OL7W"}, {"key": "OL8W"},
                {"key": "/works/OL1W"}, {"key": "/works/OL2W"},
            ],
            isbn_10=["0439023483"], authors=[{"key": "/authors/OL1A"}],
            languages=[{"key": "/languages/eng"}], covers=[-1], publish_date="1998",
        ),
        record(
            "edition", "/books/OL4M", works=[{"key": "/works/OL2W"}],
            isbn_13=["9780439023481"], identifiers={"goodreads": ["101"]},
        ),
        record("edition", "/books/OL5M", works=[]),
    )
    dump(raw, "authors", record("author", "/authors/OL1A", name="First Author"))
    dump(
        raw, "lists",
        record(
            "list", "/people/fixture-owner/lists/OL6L",
            seeds=[{"key": k} for k in ["/works/OL1W", "/books/OL3M", "/subjects/books"]],
        ),
    )
    dump(raw, "redirects", record("redirect", "/works/OL9W", location="/works/OL1W"))
    dump(raw, "ratings", "/works/OL1W\t\\N\t4\t2026-11-01")
    dump(raw, "reading-log", "/works/OL2W\t/books/OL4M\tWant to Read\t\\N")
    statements = {
        prop: [{"value": {"type": "value", "content": value}}]
        for prop, value in {
            "P648": "OL1W", "P8383": "93", "P212": "978-0-439-02348-1",
            "P136": "Q2", "P179": "Q3", "P166": "Q4", "P364": "Q5", "P407": "Q6",
        }.items()
    }
    wiki = {
        "labels": {"en": 'First "book"'}, "statements": statements,
        "sitelinks": {"enwiki": {"title": "First (book)"}},
    }
    path = dump(raw, "wikidata")
    with gzip.open(path, "wt", encoding="utf-8", newline="") as stream:
        csv.writer(stream, delimiter="\t", lineterminator="\n").writerow(
            ["Q1", json.dumps(wiki), "2026-11-30"]
        )
    expected = {
        "works": (
            ["work", "title", "subtitle", "author_keys", "subjects", "subject_places",
             "description", "covers", "first_publish_date"],
            [
                ("OL1W", "First", "One", ["OL1A", "OL2A"], ["Books"], ["Nepal"],
                 "Plain", [-1, 24], "May 1998"),
                ("OL2W", None, None, [], [], [], "Nested", [], None),
            ],
        ),
        "editions": (
            ["edition", "work", "isbn10", "isbn13", "goodreads", "langs", "covers", "publish_date"],
            [
                ("OL3M", "OL1W", ["0439023483"], [], [], ["eng"], [-1], "1998"),
                ("OL4M", "OL2W", [], ["9780439023481"], ["101"], [], [], None),
            ],
        ),
        "authors": (["author", "name"], [("OL1A", "First Author")]),
        "lists": (["list_id", "seeds"], [("OL6L", ["OL1W", "OL3M"])]),
        "ratings": (["work", "rating", "date"], [("OL1W", 4, date(2026, 11, 1))]),
        "readlog": (["work", "shelf", "date"], [("OL2W", "Want to Read", None)]),
        "redirects": (["src", "dst"], [("OL9W", "OL1W")]),
        "wikidata": (
            ["qid", "ol_ids", "gr_work_ids", "isbn13", "genres", "series", "awards",
             "orig_lang", "work_lang", "enwiki", "label_en"],
            [("Q1", ["OL1W"], ["93"], ["9780439023481"], ["Q2"], ["Q3"], ["Q4"],
              ["Q5"], ["Q6"], "First (book)", 'First "book"')],
        ),
    }
    counts = stage_dumps(raw, out, threads=1)
    assert counts == {name: len(rows) for name, (_, rows) in expected.items()}
    assert "works: skipped 2" in caplog.text
    lists = {
        "author_keys", "subjects", "subject_places", "isbn10", "isbn13", "goodreads", "langs",
        "seeds", "ol_ids", "gr_work_ids", "genres", "series", "awards", "orig_lang", "work_lang",
    }
    for name, (columns, rows) in expected.items():
        table = pl.read_parquet(out / f"{name}.parquet")
        assert table.columns == columns
        assert table.sort(columns[0]).rows() == rows
        types = {"date": pl.Date, "rating": pl.Int8, "covers": pl.List(pl.Int64)}
        types.update(dict.fromkeys(lists, pl.List(pl.String)))
        assert table.dtypes == [types.get(col, pl.String) for col in columns]


def test_only_cache_and_force(tmp_path):
    raw, out = tmp_path / "raw", tmp_path / "ol"
    path = dump(raw, "authors", record("author", "/authors/OL1A"))
    path.rename(path.with_name("previous.gz"))
    with pytest.raises(FileNotFoundError, match="pinned"):
        stage_dumps(raw, out, only=["authors"])
    dump(raw, "authors", record("author", "/authors/OL1A"))
    assert stage_dumps(raw, out, only=["authors"]) == {"authors": 1}
    dump(raw, "authors", record("author", "/authors/OL2A"), record("author", "/authors/OL3A"))
    assert stage_dumps(raw, out, only=["authors"]) == {"authors": 1}
    assert stage_dumps(raw, out, only=["authors"], force=True) == {"authors": 2}


def test_short_keys_and_redirects():
    for key in ["/works/OL1W", "/books/OL1M", "/authors/OL1A", "/people/owner/lists/OL1L"]:
        assert short_key(key) == key.rsplit("/", 1)[1]
    assert short_key("OL1W") == "OL1W"
    redirects = pl.DataFrame({"src": ["OL1W", "OL2W"], "dst": ["OL2W", "OL3W"]})
    keys = pl.Series("work", ["OL1W", "OL2W", "OL4W", None])
    assert follow_redirects(keys, redirects).to_list() == ["OL3W", "OL3W", "OL4W", None]
    assert follow_redirects(keys, redirects, 1).to_list() == ["OL2W", "OL3W", "OL4W", None]
    assert follow_redirects(keys, redirects, 0).equals(keys)
