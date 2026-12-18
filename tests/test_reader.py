from __future__ import annotations

import json

import polars as pl
import pytest

from pustak import paths, reader
from pustak.export import entries, export_site, write_lock

PAGE = "https://en.wikipedia.org/wiki/The_River"
ROW = {"repo": "mira-rai_the-river", "commit": "a" * 40, "work": "OL0W"}


def xhtml(body: str) -> bytes:
    return (
        '<!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" '
        'xmlns:epub="http://www.idpf.org/2007/ops"><head><title>River</title></head>'
        f"<body>{body}</body></html>"
    ).encode()


@pytest.fixture
def edition():
    order = ["cover", "titlepage", "imprint", "loi", "toc", "two", "one", "colophon", "uncopyright"]
    items = "".join(
        f'<item id="{k}" href="text/{k}.xhtml" media-type="application/xhtml+xml"/>'
        for k in reversed(order)
    )
    spine = "".join(f'<itemref idref="{k}"/>' for k in order)
    package = f"""<package xmlns="http://www.idpf.org/2007/opf"
        xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata>
        <dc:title>The River</dc:title><dc:language>en-US</dc:language>
        <dc:creator id="a">Mira Rai</dc:creator><meta refines="#a" property="role">aut</meta>
        <dc:creator id="t">Another Person</dc:creator><meta refines="#t" property="role">trl</meta>
        <dc:identifier>url:https://standardebooks.org/ebooks/mira-rai/the-river</dc:identifier>
        <meta property="se:url.encyclopedia.wikipedia">{PAGE}</meta>
        <meta refines="#a" property="se:url.encyclopedia.wikipedia">https://en.wikipedia.org/wiki/Rai</meta>
        <meta property="se:url.vocabulary.test">https://example.org/work/1</meta>
        <dc:source>https://www.gutenberg.org/ebooks/123</dc:source>
        <meta property="se:word-count">20</meta></metadata><manifest>{items}</manifest>
        <spine>{spine}</spine></package>"""
    return {
        reader.PACKAGE: package.encode(),
        "src/epub/text/two.xhtml": xhtml(
            '<h2>First</h2><h3>Morning</h3><p>A <em>quiet <b>river</b></em> flows.'
            '<a epub:type="noteref" href="endnotes.xhtml#n1">DROP</a> Again.</p>'
            '<blockquote><p>Listen.</p></blockquote><div epub:type="z3998:verse">'
            '<p><i>One</i><br/>Two</p></div><hr/><img src="unused" alt="DROP"/>'
        ),
        "src/epub/text/one.xhtml": xhtml('<p><span class="small-caps">Evening</span></p>'),
        "src/epub/text/colophon.xhtml": xhtml("<p>Edition credits.</p>"),
        "src/epub/text/uncopyright.xhtml": xhtml("<p>Rights notice.</p>"),
    }


def catalogue(*works: str) -> pl.DataFrame:
    return pl.DataFrame([{
        "work": work, "wikipedia_en": "http://en.wikipedia.org/wiki/The%20River",
        "title": "The River (novel)", "authors": ["Rai, Mira"], "pop_readlog": 9,
    } for work in works])


def test_match(edition):
    details = reader.metadata(reader.xml(edition[reader.PACKAGE]))
    assert details["pages"] == [PAGE]
    assert details["authors"] == ["Mira Rai"]
    assert details["gutenberg"] == [123]
    assert "https://example.org/work/1" in details["links"]
    book = ROW | details
    cat = catalogue("OL0W")
    row = reader.match_editions([book], cat).row(0, named=True)
    assert (row["decision"], row["work"], row["words"]) == ("admitted", "OL0W", 20)
    for change in [
        {"languages": ["fr"]}, {"authors": ["Mira West"]}, {"title": "Elsewhere"},
        {"pages": [PAGE.lower()]}, {"pages": []},
    ]:
        assert reader.match_editions([book | change], cat)["decision"].to_list() == ["rejected"]
    ambiguous = reader.match_editions([book], catalogue("OL0W", "OL1W"))
    assert ambiguous["reason"].to_list() == ["several catalogue works"]
    ambiguous = reader.match_editions([book, book | {"repo": "second"}], cat)
    assert ambiguous["reason"].to_list() == ["several repositories"] * 2


def test_convert(edition):
    data = reader.convert(edition.__getitem__, ROW)
    assert reader.convert(edition.__getitem__, ROW) == data
    book = json.loads(data)
    assert reader.compact(book) == data
    assert book["source"]["commit"] == ROW["commit"]
    assert book["source"]["url"].endswith("/ebooks/mira-rai/the-river")
    assert [ch["id"] for ch in book["chapters"]] == ["two", "one"]
    blocks = book["chapters"][0]["blocks"]
    assert [b["t"] for b in blocks] == ["h2", "h3", "p", "quote", "verse", "hr"]
    assert {"s": "river", "b": True, "i": True} in blocks[2]["runs"]
    assert "".join(r["s"] for r in blocks[2]["runs"]) == "A quiet river flows. Again."
    assert blocks[4]["runs"] == [[{"s": "One", "i": True}], [{"s": "Two"}]]
    assert book["chapters"][1]["blocks"][0]["runs"] == [{"s": "Evening", "sc": True}]
    assert book["end"]["colophon"][0]["runs"] == [{"s": "Edition credits."}]
    assert book["end"]["uncopyright"][0]["runs"] == [{"s": "Rights notice."}]
    assert b"DROP" not in data


@pytest.mark.parametrize(("body", "reason"), [
    ("<table><tr><td>one</td></tr></table>", "body table"),
    ("<img/>" * 4, "body image limit"),
    ('<aside epub:type="endnote">A note</aside>', "endnotes"),
    ("<p>" + "x" * reader.LIMIT + "</p>", "exceeds 1 MiB"),
], ids=["table", "images", "endnotes", "size"])
def test_unsupported(edition, body, reason):
    edition["src/epub/text/two.xhtml"] = xhtml(body)
    with pytest.raises(reader.InvalidEdition, match=reason):
        reader.convert(edition.__getitem__, ROW)


def test_unsafe_xml(edition):
    edition["src/epub/text/two.xhtml"] = xhtml("<p>&outside;</p>").replace(
        b"<!DOCTYPE html>", b'<!DOCTYPE html [<!ENTITY outside SYSTEM "missing.txt">]>'
    )
    with pytest.raises(reader.InvalidEdition, match="DTD"):
        reader.convert(edition.__getitem__, ROW)


@pytest.mark.parametrize("href", [b"../outside", b"%2e%2e/outside", b"/outside", b"file:/outside"])
def test_unsafe_href(edition, href):
    edition[reader.PACKAGE] = edition[reader.PACKAGE].replace(b"text/two.xhtml", href)
    with pytest.raises(reader.InvalidEdition, match="unsafe spine path"):
        reader.convert(edition.__getitem__, ROW)


def test_export_reader(edition, inputs, tmp_path):
    data = reader.convert(edition.__getitem__, ROW)
    sha = reader.digest(data)
    directory = paths.PROC / "reader"
    directory.mkdir()
    (directory / f"{sha}.json").write_bytes(data)
    table = reader.match_editions(
        [ROW | reader.metadata(reader.xml(edition[reader.PACKAGE]))], catalogue("OL0W")
    )
    pins = paths.PROC / "reader-editions.parquet"
    table.write_parquet(pins)
    index = {"books": {"OL0W": {"sha256": sha, "title": "The River", "words": 20}},
             "runs": ["fixture"], "pins": reader.digest(pins.read_bytes())}
    (directory / "index.json").write_bytes(reader.compact(index))
    out = tmp_path / "models"
    manifest = export_site(("open",), inputs, out)
    path = f"shared/reader/book.{sha[:10]}.json"
    ref = {"path": path, "bytes": len(data), "sha256": sha}
    assert manifest["reader"] == {
        "schema": 1, "runs": ["fixture"],
        "books": {"OL0W": ref | {"title": "The River", "words": 20}},
    }
    assert (out / path).read_bytes() == data
    assert ref in entries(manifest)
    lock = tmp_path / "lock.json"
    write_lock(manifest, "fixture", lock)
    assert any(f["path"] == path for f in json.loads(lock.read_bytes())["files"])
    index["books"].clear()
    (directory / "index.json").write_bytes(reader.compact(index))
    next_manifest = export_site(("open",), inputs, out, keep_previous=True)
    assert "reader" not in next_manifest
    assert ref in next_manifest["previous"]
