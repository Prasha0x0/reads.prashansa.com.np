from __future__ import annotations

from urllib.parse import parse_qs

import httpx
import polars as pl

from pustak import wikidata


def test_labels_batches_retry_and_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(wikidata, "PROC", tmp_path)
    monkeypatch.setattr(wikidata, "_agent", lambda: "fixture-contact")
    pauses = []
    monkeypatch.setattr(wikidata.time, "sleep", pauses.append)
    calls = []

    def respond(request):
        assert request.method == "POST"
        assert request.headers["User-Agent"] == "fixture-contact"
        assert request.headers["Accept"] == "application/sparql-results+json"
        query = parse_qs(request.content.decode("utf-8"))["query"][0]
        calls.append(query)
        if len(calls) == 1:
            return httpx.Response(429, headers={"Retry-After": "2"})
        item = "Q1" if "wd:Q1 " in query else "Q2"
        label = {"type": "literal", "xml:lang": "en", "value": f"Label {item}"}
        binding = {"item": {"type": "uri", "value": f"wd/{item}"}, "label": label}
        return httpx.Response(200, json={"results": {"bindings": [binding]}})

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        result = wikidata.genre_labels(["Q2", "Q1", "Q2"], batch=1, session=client)
        assert result.rows() == [("Q1", "en", "Label Q1"), ("Q2", "en", "Label Q2")]
        assert len(calls) == 3
        assert calls[0] == calls[1]
        assert pauses == [2, 1]
        cached = wikidata.genre_labels(["Q1"], session=client)
        assert cached.rows() == [("Q1", "en", "Label Q1")]
        assert len(calls) == 3


def test_wikipedia_title_from_sitelink():
    works = pl.DataFrame({"work": ["OL2W", "OL1W"]})
    wd = pl.DataFrame({
        "qid": ["Q5"], "ol_ids": [["OL1A", "OL1W"]], "genres": [["Q4", "Q3", "Q4"]],
        "series": [["Q8", "Q9"]], "enwiki": ["River (novel)"], "gr_work_ids": [["100"]],
        "isbn13": [[]],
    })
    labels = pl.DataFrame(
        [("Q3", "en", "Drama"), ("Q4", "en", "Mystery"), ("Q8", "en", "River series"),
         ("Q4", "hi", "Other")],
        schema=wikidata.LABEL_SCHEMA, orient="row",
    )
    unmatched, river = wikidata.enrich(works, wd, labels).to_dicts()
    assert unmatched["wikidata"] is None and unmatched["genres"] == []
    assert river["wikipedia_en"] == "River (novel)"
    assert river["series"] == "River series"
    assert river["genres"] == ["Mystery", "Drama"]
    assert river["genre_qids"] == ["Q4", "Q3"]
    assert river["gr_work_ids"] == ["100"]
