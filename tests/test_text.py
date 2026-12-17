from __future__ import annotations

from pustak.text import clean_description, clean_subjects, norm_author, norm_title, work_text


def test_norm_title_strips_series():
    assert norm_title("The Way of Kings (The Stormlight Archive, #1)") == "way of kings"
    assert norm_title("An Apple (Revised)") == "apple revised"


def test_devanagari_title_kept():
    title = "\u0928\u0947\u092a\u093e\u0932\u0940 \u092a\u0941\u0938\u094d\u0924\u0915"
    assert norm_title("  " + title) == title
    assert norm_author("Le Guin, Ursula") == "ursula le guin"
    assert norm_author("A,B,C") == "a b c"


def test_clean_description_html_markdown():
    s = (
        "<p>**Bold** &amp; *bright*<br> [a link](target)   here.</p>"
        "<p>__Last__ [part][1]. ([source][1])</p>\n[1]: https://example.invalid"
    )
    assert clean_description(s) == "Bold & bright\na link here.\n\nLast part."
    assert clean_description("Text\n(Source: archive)") == "Text"
    assert clean_description("<p>*</p>\n----------\n") == ""
    assert clean_description("First\n----------\n\nAlso contained in:\nextra") == "First"
    assert clean_description("First\n----------\nSecond") == "First\n\nSecond"


def test_subjects():
    source = ["In Library", " ", "Series:2", "NEPAL ", "nepal", "Accessible Books"]
    assert clean_subjects(source + [str(n) for n in range(20)]) == ["Nepal"]
    assert clean_subjects(None) == []


def test_subjects_drop_authority_codes_and_life_dates():
    assert clean_subjects([
        "Trojan War. fast (OCoLC)fst01157294", "Names (OCoLC) / Biography",
        "History fst012345", "Names fast (local)", "A823.3", "PZ7", "PR4034",
        "1234.5a", "Sartre, jean paul, 1905-1980", "Writer, 1970- ",
        "Sartre, Jean Paul", "World War II",
    ]) == ["Sartre, Jean Paul", "World War II"]


def test_subjects_slashes_and_length_limits():
    child = "Children's Books/"
    short = child.ljust(39, "a")
    assert clean_subjects([
        "FICTION / Romance / Contemporary Women", "contemporary women",
        child + "Ages 9-12 Fiction", short, short + "a", "History--Europe",
        "AB", "Art", "a" * 60, "b" * 61,
    ]) == [
        "Contemporary women", child + "Ages 9-12 Fiction", short, "History--Europe",
        "Art", "a" * 60,
    ]


def test_subjects_fiction_lists_case_and_translations():
    assert clean_subjects([
        "Fiction, Romance, Historical, Regency", "ROMANCE", "Juvenile fiction, Animals",
        "Ficci\u00f3n juvenil", "MAGOS", "magos", "Food, Wine", "New York",
    ]) == [
        "Fiction", "Romance", "Historical", "Regency", "Juvenile fiction", "Animals",
        "Ficci\u00f3n juvenil", "Magos", "Food, Wine", "New York",
    ]


def test_subjects_limit_after_splitting_and_deduplication():
    topics = [f"Topic {i}" for i in range(15)]
    assert clean_subjects(["Fiction, FICTION, " + ", ".join(topics)]) == ["Fiction", *topics[:11]]


def test_work_text_template_stable():
    row = dict(title="River", subtitle="Poems", authors=["A", "B"], series="Water",
               year=1998, genres=["Poetry"], subjects=["Rivers"], description="Along the river")
    assert work_text(row, 7) == (
        "Title: River: Poems\nBy: A, B\nSeries: Water\nYear: 1998\nGenres: Poetry, Rivers"
        "\n\nAlong"
    )
    assert work_text({"description": "One two"}, 3) == "One"
    assert work_text({"title": "River", "description": "Longword"}, 2) == "Title: River"
