from __future__ import annotations

import json

import polars as pl
import pytest

from pustak import paths, reader
from pustak.export import entries, export_site, write_lock

PAGE = "https://en.wikipedia.org/wiki/Pride_and_Prejudice"
SOURCE = "https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice"
ROW = {"repo": "jane-austen_pride-and-prejudice", "commit": "a" * 40, "work": "OL0W"}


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
        <dc:title>Pride and Prejudice</dc:title><dc:language>en-US</dc:language>
        <dc:creator id="author">Jane Austen</dc:creator>
        <meta refines="#author" property="role">aut</meta>
        <dc:creator id="editor">Another Person</dc:creator>
        <meta refines="#editor" property="role">edt</meta>
        <dc:identifier id="uid">{SOURCE}</dc:identifier>
        <link href="{PAGE}" rel="schema:sameAs"/>
        <link href="https://en.wikipedia.org/wiki/Jane_Austen" rel="schema:sameAs"
              refines="#author"/>
        <link href="https://en.wikipedia.org/wiki/Editor" rel="schema:sameAs" refines="#editor"/>
        <link href="https://en.wikipedia.org/wiki/Artist" rel="schema:sameAs" refines="#artist"/>
        <link href="https://en.wikipedia.org/wiki/Unrelated" rel="alternate"/>
        <link href="https://fr.wikipedia.org/wiki/Autre" rel="schema:sameAs"/>
        <meta property="se:url.vocabulary.test">https://example.org/work/1</meta>
        <dc:source>https://www.gutenberg.org/ebooks/42671</dc:source>
        <dc:source>https://www.gutenberg.org/ebooks/1342</dc:source>
        <dc:source>https://example.org/ebooks/100</dc:source>
        <meta property="se:word-count">20</meta></metadata><manifest>{items}</manifest>
        <spine>{spine}</spine></package>"""
    return {
        reader.PACKAGE: package.encode(),
        "src/epub/text/titlepage.xhtml": xhtml('<section epub:type="titlepage"><svg/></section>'),
        "src/epub/text/imprint.xhtml": xhtml('<section epub:type="imprint"><p>Imprint.</p></section>'),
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


@pytest.fixture
def book(edition):
    return ROW | reader.metadata(reader.xml(edition[reader.PACKAGE]))


def catalogue(*works: str, **fields) -> pl.DataFrame:
    return pl.DataFrame([{
        "work": work, "wikipedia_en": "pride and Prejudice", "title": "Pride and Prejudice (novel)",
        "authors": ["Austen, Jane"], "pop_readlog": 9, **fields,
    } for work in works])


def test_metadata(edition, book):
    assert book["pages"] == [PAGE]
    assert book["authors"] == ["Jane Austen"]
    assert book["gutenberg"] == [42671, 1342]
    assert book["url"] == SOURCE
    assert "https://example.org/work/1" in book["links"]
    legacy = edition[reader.PACKAGE].replace(
        f'<link href="{PAGE}" rel="schema:sameAs"/>'.encode(),
        f'<meta property="se:url.encyclopedia.wikipedia">{PAGE}</meta>'.encode(),
    )
    assert reader.metadata(reader.xml(legacy))["pages"] == [PAGE]


def test_wikipedia_match(book, tmp_path):
    encoded = "https://en.wikipedia.org/wiki/pride%20and_Prejudice"
    table = reader.match_editions([book | {"pages": [encoded]}], catalogue("OL0W"))
    pins = tmp_path / "reader-editions.parquet"
    table.write_parquet(pins)
    stored = pl.read_parquet(pins)
    assert stored.schema["gutenberg_ids"] == pl.List(pl.Int64)
    row = stored.row(0, named=True)
    assert (row["decision"], row["work"], row["words"]) == ("admitted", "OL0W", 20)
    assert (row["match_method"], row["wikipedia"]) == ("wikipedia", PAGE)
    assert row["gutenberg_ids"] == [42671, 1342]


@pytest.mark.parametrize("change", [
    {"authors": ["Jane West"]}, {"title": "Elsewhere"},
    {"pages": [PAGE.lower()]}, {"pages": []},
])
def test_wikipedia_requires_article_title_and_surname(book, change):
    row = reader.match_editions([book | change], catalogue("OL0W")).row(0, named=True)
    assert row["decision"] == "rejected"
    assert row["match_method"] is None
    assert row["gutenberg_ids"] == [42671, 1342]


@pytest.mark.parametrize("article", ["The", "A", "An"])
def test_exact_fallback(book, article):
    cat = catalogue(
        "OL0W", wikipedia_en=None, title=f"{article} ＰＲＩＤＥ  and Prejudice!",
        authors=["Another Author", "JANE   Austen."],
    )
    row = reader.match_editions([book], cat).row(0, named=True)
    assert (row["work"], row["decision"], row["match_method"]) == (
        "OL0W", "admitted", "title-author",
    )
    assert row["wikipedia"] == PAGE
    assert row["gutenberg_ids"] == [42671, 1342]


@pytest.mark.parametrize(("title", "authors"), [
    ("Pride and Prejudice", ["James Austen"]),
    ("Pride and Prejudice", ["J. Austen"]),
    ("Pride and Prejudice (novel)", ["Jane Austen"]),
    ("Pride and Prejudice", []),
])
def test_fallback_requires_exact_title_and_full_author(book, title, authors):
    cat = catalogue("OL0W", wikipedia_en=None, title=title, authors=authors)
    assert reader.match_editions([book], cat)["decision"].to_list() == ["rejected"]


@pytest.mark.parametrize("page", [None, "Pride and Prejudice"])
def test_both_tiers_require_english(book, page):
    cat = catalogue("OL0W", title=book["title"], authors=book["authors"], wikipedia_en=page)
    row = reader.match_editions([book | {"languages": ["fr"]}], cat).row(0, named=True)
    assert row["reason"] == "non-English or missing language"
    assert row["match_method"] is None


def test_wikipedia_precedes_fallback(book):
    cat = catalogue("OL0W", title=book["title"], authors=book["authors"])
    cat = pl.concat([cat, cat.with_columns(
        pl.lit("OL1W").alias("work"), pl.lit("Different article").alias("wikipedia_en"),
    )])
    row = reader.match_editions([book], cat).row(0, named=True)
    assert (row["work"], row["match_method"]) == ("OL0W", "wikipedia")


@pytest.mark.parametrize("page", [None, "Pride and Prejudice"])
def test_ambiguous_works(book, page):
    cat = catalogue("OL0W", "OL1W", title=book["title"], authors=book["authors"], wikipedia_en=page)
    row = reader.match_editions([book], cat).row(0, named=True)
    assert (row["decision"], row["reason"]) == ("rejected", "several catalogue works")


@pytest.mark.parametrize("second_page", [[], [PAGE]])
def test_competing_repositories(book, second_page):
    second = book | {"repo": "second", "pages": second_page}
    table = reader.match_editions([book, second], catalogue("OL0W"))
    assert table["decision"].to_list() == ["rejected"] * 2
    assert table["reason"].to_list() == ["several repositories"] * 2


def test_convert(edition):
    data = reader.convert(edition.__getitem__, ROW)
    assert reader.convert(edition.__getitem__, ROW) == data
    book = json.loads(data)
    assert reader.compact(book) == data
    assert book["source"]["commit"] == ROW["commit"]
    assert book["source"]["url"] == SOURCE
    assert [ch["id"] for ch in book["chapters"]] == ["two", "one", "front-matter-imprint"]
    assert [ch["title"] for ch in book["chapters"]] == ["First", "Part 2", "Part 3"]
    blocks = book["chapters"][0]["blocks"]
    assert [b["t"] for b in blocks] == ["h2", "h3", "p", "quote", "verse", "hr"]
    assert {"s": "river", "b": True, "i": True} in blocks[2]["runs"]
    assert "".join(r["s"] for r in blocks[2]["runs"]) == "A quiet river flows. Again."
    assert blocks[4]["runs"] == [[{"s": "One", "i": True}], [{"s": "Two"}]]
    assert book["chapters"][1]["blocks"][0]["runs"] == [{"s": "Evening", "sc": True}]
    assert book["end"]["colophon"][0]["runs"] == [{"s": "Edition credits."}]
    assert book["end"]["uncopyright"][0]["runs"] == [{"s": "Rights notice."}]
    assert b"DROP" not in data


def test_collection(edition):
    edition["src/epub/text/two.xhtml"] = xhtml(
        '<section epub:type="frontmatter dedication"><h2>Dedication</h2><p>For Jo.</p></section>'
        '<section epub:type="bodymatter part"><h2>Tales</h2>'
        '<nav epub:type="toc"><h2>Contents</h2><ol><li>DROP</li></ol></nav>'
        '<article epub:type="z3998:fiction"><header><h2>Peter Rabbit</h2></header>'
        '<p>Four little rabbits lived here.</p><p>Peter ran.</p></article>'
        '<section epub:type="chapter"><h3>The <i>Tailor</i></h3>'
        '<p>He threaded the needle.</p></section></section>'
    )
    edition["src/epub/text/one.xhtml"] = xhtml(
        '<section epub:type="backmatter"><h2>Afterword</h2><p>In closing.</p></section>'
    )
    data = reader.convert(edition.__getitem__, ROW)
    assert reader.convert(edition.__getitem__, ROW) == data
    chapters = json.loads(data)["chapters"]
    assert [c["title"] for c in chapters] == [
        "Peter Rabbit", "The Tailor", "Afterword", "Part 4", "Dedication",
    ]
    assert len({c["id"] for c in chapters}) == len(chapters)
    assert [b["t"] for b in chapters[0]["blocks"]] == ["h2", "p", "p"]
    assert chapters[1]["blocks"][1]["runs"] == [{"s": "He threaded the needle."}]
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
    index = {"books": {"OL0W": {"sha256": sha, "title": "Pride and Prejudice", "words": 20}},
             "runs": ["fixture"], "pins": reader.digest(pins.read_bytes())}
    (directory / "index.json").write_bytes(reader.compact(index))
    out = tmp_path / "models"
    manifest = export_site(("open",), inputs, out)
    path = f"shared/reader/book.{sha[:10]}.json"
    ref = {"path": path, "bytes": len(data), "sha256": sha}
    assert manifest["reader"] == {
        "schema": 1, "runs": ["fixture"],
        "books": {"OL0W": ref | {"title": "Pride and Prejudice", "words": 20}},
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
