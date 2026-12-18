from __future__ import annotations

import json

import pytest

from pustak import reader_gutenberg as pg


@pytest.mark.parametrize(("contents", "first", "second"), [
    (
        "CONTENTS\nThe Tale of Peter Rabbit\nThe Tailor of Gloucester",
        "THE TALE OF PETER RABBIT", "THE TAILOR OF GLOUCESTER",
    ),
    (
        "Table of Contents\n\nThe Tale of Peter Rabbit ..... 1\n\nThe Tailor of Gloucester ..... 9",
        "The Tale of Peter Rabbit", "The Tailor of Gloucester",
    ),
    (
        "Chapter I. Departure\nChapter II. Return",
        "CHAPTER I", "CHAPTER II",
    ),
])
def test_start_after_contents(contents, first, second):
    row = {"work": "OL1W", "ebook": 1, "title": "Two Tales", "authors": ["A. Writer"]}
    opening = (
        f"{first}\n\nFour little rabbits lived here.\n\nPeter left.\n\n"
        f"{second}\nThe tailor cut the cloth."
    )
    data = (
        "*** START OF THE PROJECT GUTENBERG EBOOK TWO TALES ***\n"
        f"TWO TALES\n\nBy A. Writer\n\nTwo Tales\n\n{contents}\n\n{opening}\n"
        "*** END OF THE PROJECT GUTENBERG EBOOK TWO TALES ***"
    ).encode()

    physical, listed = pg.reading_lines(pg.body(data), row)
    assert physical == opening.splitlines()
    assert listed == {pg.entry_key(first), pg.entry_key(second)}

    encoded, words = pg.convert(data, row)
    assert pg.convert(data, row) == (encoded, words)
    chapters = json.loads(encoded)["chapters"]
    assert [c["title"] for c in chapters] == [first, second]
    assert [b["runs"][0]["s"] for b in chapters[0]["blocks"]] == [
        first, "Four little rabbits lived here.", "Peter left.",
    ]
    assert [b["runs"][0]["s"] for b in chapters[1]["blocks"]] == [
        second, "The tailor cut the cloth.",
    ]
    assert words == 12
