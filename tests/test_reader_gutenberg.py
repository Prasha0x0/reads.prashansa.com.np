from __future__ import annotations

import csv
import io
import json

import polars as pl
import pytest

from pustak import reader
from pustak import reader_gutenberg as pg

ROW = {"work": "OL1W", "ebook": 21, "title": "The River", "authors": ["Jane Smith"]}


def catalogue(**changes):
    return pl.DataFrame([{
        "work": "OL1W", "authors": ["Jane Smith"], "title": "River!", "langs": ["eng"],
        "pop_readlog": 8, **changes,
    }])


def feed(*rows, counts=True):
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    fields = ["Text#", "Type", "Title", "Language", "Authors"]
    writer.writerow(fields + (["Downloads"] if counts else []))
    for changes in rows:
        row = [21, "Text", "The River", "en", "Smith, Jane, 1810-1880", 9]
        for index, value in changes.items():
            row[index] = value
        writer.writerow(row if counts else row[:5])
    return stream.getvalue().encode()


def rdf(rights="Public domain in the USA.", mime="text/plain; charset=utf-8", extra=""):
    return f"""<rdf:RDF xmlns:rdf="{pg.RDF[1:-1]}" xmlns:d="{pg.DC[1:-1]}"
        xmlns:p="{pg.PG[1:-1]}"><p:ebook rdf:about="ebooks/21">
        <d:rights>{rights}</d:rights>{extra}<d:hasFormat>
        <p:file rdf:about="https://www.gutenberg.org/cache/epub/21/pg21.txt"><d:format>
        <rdf:Description><rdf:value>{mime}</rdf:value></rdf:Description>
        </d:format></p:file></d:hasFormat></p:ebook></rdf:RDF>""".encode()


def text(body):
    return (
        "Header\n*** start of this Project Gutenberg e-book RIVER ***\n\n"
        + body + "\n\n***END OF THE PROJECT GUTENBERG EBOOK RIVER***\nFooter"
    ).encode()


def test_rank():
    rows = ({0: 1, 5: 0}, {0: 4, 5: 12}, {0: 2, 5: 12})
    assert pg.select(feed(*rows), catalogue(), set())[0]["ebook"] == 2
    assert pg.select(feed(*rows, counts=False), catalogue(), set())[0]["ebook"] == 1
    assert pg.select(feed({}), catalogue(authors=["Smith, Jane"]), set())[0] == (
        ROW | {"popularity": 8}
    )


@pytest.mark.parametrize("changes", [
    {1: "Sound"}, {2: "The Rivers"}, {3: "fr"}, {3: "en; fr"}, {4: "Smith, John"},
    {4: "Smith, Jane; Jones, Jill"}, {4: "Smith, J."},
])
def test_strict(changes):
    assert not pg.select(feed(changes), catalogue(), set())


@pytest.mark.parametrize("title", [
    "River, Vol. I", "River Volume Two", "River Part 3", "River Collection", "River (abridged)",
])
def test_excluded_titles(title):
    assert not pg.select(feed({2: title}), catalogue(title=title), set())


def test_work_constraints():
    data = feed({})
    assert not pg.select(data, catalogue(langs=["fre"]), set())
    assert not pg.select(data, catalogue(), {"OL1W"})
    assert not pg.select(data, pl.concat([catalogue(), catalogue(work="OL2W")]), {"OL2W"})


@pytest.mark.parametrize("change", [
    {"rights": "Copyrighted."}, {"rights": ""}, {"rights": "Posted with permission."},
    {"extra": "<d:description>Used by permission</d:description>"}, {"mime": "text/html"},
])
def test_rights_and_format(change):
    pg.check_rdf(rdf(), 21)
    with pytest.raises(reader.InvalidEdition):
        pg.check_rdf(rdf(**change), 21)
    with pytest.raises(reader.InvalidEdition):
        pg.check_rdf(rdf(), 12)


@pytest.mark.parametrize("credit", ["Produced by", "Transcribed by", "E-text prepared by"])
def test_conversion(credit):
    data = text(
        f"{credit} a volunteer\nand assistants\n\nCHAPTER I\n\n"
        "A _little\nriver_ ran.\nProject Gutenberg notice.\nBirds sang.\n\n"
        "    Cold sky\n    Warm earth\n\nII\n\nProject\nGutenberg notice\nLast line.\n\n"
        "Gutenberg-tm notice.\n\nAFTERWORD\n\nThe end."
    )
    encoded, words = pg.convert(data, ROW)
    assert pg.convert(data, ROW) == (encoded, words)
    book = json.loads(encoded)
    assert book["source"]["url"].endswith("/ebooks/21")
    assert [c["title"] for c in book["chapters"]] == ["CHAPTER I", "II", "AFTERWORD"]
    blocks = book["chapters"][0]["blocks"]
    assert blocks[0]["t"] == "h2"
    assert blocks[1]["runs"] == [{"s": "A "}, {"s": "little river", "i": True},
                                 {"s": " ran. Birds sang."}]
    assert blocks[2] == {"t": "verse", "runs": [[{"s": "Cold sky"}], [{"s": "Warm earth"}]]}
    assert book["chapters"][1]["blocks"][1]["runs"] == [{"s": "Last line."}]
    for unwanted in ("Header", "Footer", "volunteer", "Gutenberg", "assistants"):
        assert unwanted not in json.dumps(book["chapters"])


def test_fallback_and_limits():
    paragraph = "word " * 2000
    book = json.loads(pg.convert(text("\n\n".join([paragraph] * 3)), ROW)[0])
    assert [c["title"] for c in book["chapters"]] == ["Part 1", "Part 2"]
    for data in (b"no markers", text("body").split(b"***END")[0], text("x" * reader.LIMIT)):
        with pytest.raises(reader.InvalidEdition):
            pg.convert(data, ROW)


def test_fetch_cache_and_offline_build(tmp_path, monkeypatch):
    proc = tmp_path / "proc"
    raw = tmp_path / "raw"
    proc.mkdir()
    catalogue().write_parquet(proc / "catalogue.parquet")
    pl.DataFrame(schema=reader.SCHEMA).write_parquet(proc / "reader-editions.parquet")
    client = pg.Client([pg.DEFAULT_MIRROR], raw / "gutenberg", "pustak-test")
    urls = []
    files = {
        pg.CATALOGUE: feed({}),
        pg.DEFAULT_MIRROR + "cache/epub/21/pg21.rdf": rdf(),
        pg.DEFAULT_MIRROR + "cache/epub/21/pg21.txt": text("A quiet river."),
    }

    def download(url):
        urls.append(url)
        return files[url]

    monkeypatch.setattr(client, "download", download)
    reader._select(proc, raw / "gutenberg", client)
    reader._fetch(proc, raw / "gutenberg", client)
    reader._fetch(proc, raw / "gutenberg", client)
    assert urls == list(files)
    metrics = reader.build_both(proc, raw, "fixture")
    assert metrics["books"] == metrics["gutenberg"] == 1
    index = json.loads((proc / "reader/index.json").read_bytes())
    path = proc / "reader" / (index["books"]["OL1W"]["sha256"] + ".json")
    assert path.stat().st_size == metrics["bytes"]
    monkeypatch.setattr(reader, "TOTAL_BYTES", metrics["bytes"] - 1)
    assert reader.build_both(proc, raw, "fixture")["books"] == 0


def test_mirror_fallback_and_denial(tmp_path, monkeypatch):
    bases = ["https://first.invalid/", "https://second.invalid/"]
    client = pg.Client(bases, tmp_path, "pustak-test")
    urls = []

    def missing(url):
        urls.append(url)
        if url.startswith(bases[0]):
            raise FileNotFoundError
        return b"second"

    monkeypatch.setattr(client, "download", missing)
    assert client.file(21, "rdf") == b"second"
    assert urls == [base + "cache/epub/21/pg21.rdf" for base in bases]

    def forbidden(url):
        assert url.startswith(bases[0])
        raise pg.Forbidden

    monkeypatch.setattr(client, "download", forbidden)
    with pytest.raises(pg.Forbidden):
        client.file(21, "txt")
