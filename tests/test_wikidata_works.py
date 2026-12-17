from __future__ import annotations

from urllib.parse import parse_qs

import httpx
import polars as pl
import pytest
from polars.testing import assert_frame_equal

from pustak import catalogue, wikidata


@pytest.fixture
def pauses(monkeypatch):
    delays = []
    monkeypatch.setattr(wikidata.time, "sleep", delays.append)
    monkeypatch.setattr(wikidata, "_agent", lambda: "fixture-client")
    return delays


def query_text(request):
    assert request.method == "POST"
    assert request.headers["User-Agent"] == "fixture-client"
    assert request.headers["Accept"] == "application/sparql-results+json"
    return parse_qs(request.content.decode("utf-8"))["query"][0]


def binding(matched, item="Q7", **properties):
    values = {"matched": matched, "item": f"wd/{item}", **properties}
    return {key: {"value": value} for key, value in values.items()}


def results(*rows):
    return httpx.Response(200, json={"results": {"bindings": list(rows)}})


def test_work_items_batches_and_cache(tmp_path, pauses):
    cache = tmp_path / "works.parquet"
    queries = []

    def respond(request):
        query = query_text(request)
        queries.append(query)
        assert "VALUES ?ol" in query
        if '"OL1W"' in query:
            assert '"OL2W"' in query
            return results(binding(
                "OL1W", genre_qids="wd/Q6|wd/Q5", series_qids="wd/Q8",
                isbn13="9780306406157", gr_work_ids="81|82", title="Book (novel)",
            ))
        return results()

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        keys = ["OL1W", "OL2W", "OL1W", "OL3W"]
        frame = wikidata.work_items(keys, [], cache=cache, session=client, batch=2)
        assert frame.schema == wikidata.WORK_SCHEMA
        assert frame.rows() == [
            ("OL1W", "Q7", ["Q6", "Q5"], ["Q8"], [81, 82], ["9780306406157"], "Book (novel)"),
            ("OL2W", None, [], [], [], [], None),
            ("OL3W", None, [], [], [], [], None),
        ]
        assert len(queries) == 2
        assert pauses == [1]
        cached = wikidata.work_items(["OL3W", "OL1W"], [], session=client, cache=cache)
        assert cached.rows() == [frame.row(2), frame.row(0)]
        assert len(queries) == 2
        wikidata.work_items(["OL2W", "OL4W"], [], session=client, cache=cache)
        assert len(queries) == 3
        assert '"OL4W"' in queries[-1] and '"OL2W"' not in queries[-1]


def test_work_items_gr_route(tmp_path, pauses):
    calls = []

    def respond(request):
        query = query_text(request)
        calls.append(query)
        if "VALUES ?ol" in query:
            return results(binding("OL1W", gr_work_ids="112"))
        assert "VALUES ?gr" in query and "?item wdt:P8383 ?gr" in query
        assert '"113"' in query and '"112"' not in query
        return results(binding("113", "Q42", gr_work_ids="113|118"))

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        frame = wikidata.work_items(
            ["OL2W", "OL1W"], [(112, "OL1W"), (113, "OL2W")],
            session=client, cache=tmp_path / "works.parquet",
        )
    assert frame.select("work", "qid", "gr_work_ids").rows() == [
        ("OL2W", "Q42", [113, 118]), ("OL1W", "Q7", [112]),
    ]
    assert len(calls) == 2
    assert pauses == [1]


def test_retry_on_429(tmp_path, pauses):
    calls = []

    def respond(request):
        calls.append(query_text(request))
        if len(calls) == 1:
            return httpx.Response(429, headers={"Retry-After": "7"})
        return results(binding("OL3W"))

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        frame = wikidata.work_items(["OL3W"], [], session=client, cache=tmp_path / "works.parquet")
    assert calls == [calls[0], calls[0]]
    assert pauses == [7]
    assert frame["qid"].to_list() == ["Q7"]


def test_timeout_halves_batch(tmp_path, pauses):
    groups = []

    def respond(request):
        query = query_text(request)
        group = [key for key in ["OL1W", "OL2W", "OL3W", "OL4W"] if f'"{key}"' in query]
        groups.append(group)
        if len(group) > 2:
            raise httpx.ReadTimeout("fixture timeout", request=request)
        return results(binding("|".join(group)))

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        keys = ["OL1W", "OL2W", "OL3W", "OL4W"]
        frame = wikidata.work_items(keys, [], batch=4, cache=tmp_path / "works", session=client)
    assert groups == [keys, keys[:2], keys[2:]]
    assert frame["qid"].to_list() == ["Q7"] * 4


@pytest.fixture
def built_catalogue(tmp_path, monkeypatch, pauses):
    source = tmp_path / "catalogue.parquet"
    original = pl.DataFrame({
        "work": ["OL3W", "OL1W", "OL2W"],
        "id": pl.Series([21, 5, 17], dtype=pl.Int32),
        "title": ["Third", "First", "Second"],
        "subjects": [["A", "B"], [], None],
        "goodreads_work_ids": [[15], [], []],
        "isbn13": [["9780439023481"], [], []],
        "wikidata": ["Q99", None, None],
        "series": ["Old", None, None],
        "genres": [["Old"], [], []],
    })
    original.write_parquet(source)
    monkeypatch.setattr(catalogue, "PROC", tmp_path)
    monkeypatch.setattr(wikidata, "PROC", tmp_path)
    index = tmp_path / "index"
    index.mkdir()
    pl.DataFrame({"isbn13": ["9780306406157"], "work": ["OL9W"]}).write_parquet(
        index / "isbn13.parquet"
    )
    log = {}

    class Run:
        def log(self, **metrics):
            log.update(metrics)

        def finish(self):
            log["finished"] = True

    def start_run(kind, track, model, role, config):
        assert (kind, track, model, role) == ("data", "shared", "wikidata-enrich", "data")
        assert config["path"] == str(source)
        return Run()

    monkeypatch.setattr(catalogue, "start_run", start_run)

    def respond(request):
        query = query_text(request)
        if "VALUES ?ol" in query:
            return results()
        if "VALUES ?gr" in query:
            assert '"15"' in query
            return results(binding(
                "15", title="Third (novel)", genre_qids="wd/Q8|wd/Q6|wd/Q5",
                series_qids="wd/Q4|wd/Q9", gr_work_ids="15|17",
                isbn13="0-306-40615-2|9780439023481|9780140327243|invalid",
            ))
        for qid in ["Q8", "Q6", "Q5", "Q4", "Q9"]:
            assert f"wd:{qid} " in query
        assert all(f'"{lang}"' in query for lang in ["en", "hi", "ne"])
        return results(*[
            {"item": {"value": f"wd/{qid}"}, "label": {"value": label, "xml:lang": lang}}
            for qid, lang, label in [
                ("Q8", "en", "Drama"), ("Q6", "en", "Mystery"), ("Q5", "en", "Drama"),
                ("Q4", "en", "Cycle"), ("Q4", "hi", "Other"), ("Q9", "en", "Second cycle"),
            ]
        ])

    original_items = wikidata.work_items
    original_labels = wikidata.genre_labels
    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        monkeypatch.setattr(
            wikidata, "work_items",
            lambda keys, pairs: original_items(
                keys, pairs, session=client, cache=tmp_path / "works.parquet"
            ).reverse(),
        )
        monkeypatch.setattr(wikidata, "genre_labels", lambda ids: original_labels(ids, session=client))
        yield source, original, log


def test_enrich_keeps_ids_and_order(built_catalogue):
    path, original, log = built_catalogue
    dest = path.with_name("enriched.parquet")
    counts = catalogue.enrich_catalogue(path, out=dest)
    enriched = pl.read_parquet(dest)
    preserved = ["work", "id", "title", "subjects"]
    assert_frame_equal(enriched.select(preserved), original.select(preserved))
    assert_frame_equal(pl.read_parquet(path), original)
    assert enriched.select(
        "wikidata", "wikipedia_en", "genre_qids", "genres", "series", "goodreads_work_ids"
    ).rows() == [
        ("Q7", "Third (novel)", ["Q8", "Q6", "Q5"], ["Drama", "Mystery"], "Cycle", [15, 17]),
        (None, None, [], [], None, []),
        (None, None, [], [], None, []),
    ]
    assert counts == {"with_qid": 1, "with_wikipedia": 1, "with_genres": 1, "with_series": 1}
    assert log == counts | {"finished": True}


def test_enrich_drops_conflicting_isbn(built_catalogue):
    path, _, _ = built_catalogue
    catalogue.enrich_catalogue(path)
    enriched = pl.read_parquet(path)
    assert enriched["isbn13"].to_list() == [["9780439023481", "9780140327243"], [], []]
