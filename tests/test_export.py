from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path

import numpy as np
import polars as pl
import pytest
from scipy.sparse import csr_matrix

from pustak import artifacts as wire
from pustak import fetch, paths
from pustak.checksite import check_site
from pustak.encoder import quantize_int8
from pustak.export import (
    Writer,
    _regional_fact,
    _shared,
    entries,
    export_site,
    json_bytes,
    write_lock,
)
from pustak.fusion import FusionWeights, Profile, fused_scores, ranked_ids

ISBN = 9780385353311  # The `inputs` fixture in conftest.py gives this ISBN to work 0.


@pytest.fixture(autouse=True)
def display_config(tmp_path, monkeypatch):
    folder = tmp_path / "display-config"
    folder.mkdir()
    monkeypatch.setattr(paths, "CONFIG", folder)
    return folder / "display-overrides.toml"


def test_csr_roundtrip(tmp_path):
    path = tmp_path / "cf.bin"
    matrix = csr_matrix(([1.0, 0.5, 0.25], ([0, 0, 2], [0, 300, 128])), shape=(3, 301))
    wire.write_csr(path, matrix)
    assert path.read_bytes()[50:55] == bytes([2, 0, 172, 2, 255])
    restored = wire.read_csr(path)
    np.testing.assert_array_equal(restored.indices, matrix.indices)
    np.testing.assert_array_equal(restored.indptr, matrix.indptr)
    np.testing.assert_allclose(restored.data, matrix.data, atol=1 / 510 + 1e-7)


def test_vec_roundtrip(tmp_path):
    q = np.array([[1, -127], [0, 42]], np.int8)
    path = tmp_path / "vec.bin"
    wire.write_vec(path, q)
    np.testing.assert_array_equal(wire.read_vec(path), q)
    assert path.read_bytes()[:32] == (
        b"PUSTAK01\x01\x00\x01\x00\x02\x00\x00\x00\x02\x00\x00\x00" + bytes(12)
    )


def test_idmap_lookup(tmp_path):
    path = tmp_path / "isbn.bin"
    wire.write_idmap(path, [9790385353310, ISBN], [8, 4])
    keys, ids = wire.read_idmap(path)
    pos = keys.searchsorted(ISBN)
    assert keys[pos] == ISBN and ids[pos] == 4
    assert int.from_bytes(path.read_bytes()[32:40], "little") == ISBN


@pytest.mark.parametrize(("title", "author", "subjects", "expected"), [
    ("गोदान", "Premchand", [], "Title in Devanagari"),
    ("Godan", "प्रेमचंद", [], "Author in Devanagari: प्रेमचंद"),
    ("A", "B", ["Modern Hindi literature"], "Subject: Modern Hindi literature"),
    ("A", "B", ["INDIC LITERATURE"], "Subject: INDIC LITERATURE"),
    ("A", "B", ["Kathmandu Valley"], "Subject: Kathmandu Valley"),
    ("A", "B", ["India travel", "Historical fiction"], "Subjects: India travel · Historical fiction"),
    ("A", "B", ["Indian fiction"], "Subject: Indian fiction"),
    ("A", "B", ["India travel"], None),
    ("A", "B", ["Fiction"], None),
])
def test_regional_evidence(title, author, subjects, expected):
    assert _regional_fact(title, author, subjects) == expected


@pytest.mark.parametrize("csv_data", [
    "book_id,goodreads_book_id,title,original_title\n"
    "7,65,Anna Karenina,Анна Каренина\n",
    "book_id,original_title\n65,Anna Karenina\n",
])
def test_catalogue_display_and_search_titles(tmp_path, inputs, monkeypatch, csv_data):
    books = tmp_path / "goodbooks-10k" / "books.csv"
    books.parent.mkdir()
    books.write_text(csv_data, encoding="utf-8")
    monkeypatch.setattr(fetch, "raw_path", lambda source, name: tmp_path / source / name)

    originals = ["Анна Каренина", "Бесы", "गोदान", "Les Misérables", "Երկիր", "Été", "本 A"]
    wiki = [
        "Anna Karenin (novel)", "Demons (novel)", "The Gift of a Cow", "The Wretched",
        None, "Summer", "Book A",
    ]
    display = ["Anna Karenina", "Demons", *originals[2:]]
    english = ["Anna Karenin", None, *wiki[2:]]
    cat = pl.read_parquet(paths.PROC / "catalogue.parquet").sort("id").head(len(originals))
    cat = cat.with_columns(
        pl.Series("title", originals),
        pl.Series("wikipedia_en", wiki),
        pl.Series("goodreads_ids", [[42, 65], [7], [], [], [], [], []]),
    )
    writer = Writer(tmp_path, "shared")
    _shared(writer, cat)

    def read_group(group):
        return json.loads((tmp_path / writer.groups[group][0]["path"]).read_bytes())

    rows = read_group("catalogue")
    assert [row[:3] for row in rows] == [
        [i, f"OL{i}W", title] for i, title in enumerate(display)
    ]
    assert all(len(row) == 9 for row in rows)
    assert [row[8] for row in rows] == english
    for group in ("search-full", "search-top5k"):
        docs = sorted(read_group(group))
        assert len(docs) == len(rows)
        for row, (i, title, author) in zip(rows, docs, strict=True):
            assert (i, author) == (row[0], row[3])
            assert display[i] in title and originals[i] in title
            if english[i]:
                assert english[i] in title


def test_english_titles_and_primary_author(tmp_path, inputs):
    suffixes = [
        "book", "novel", "memoir", "novella", "play", "poem", "short story", "story collection",
        "collection", "series", "comics", "manga", "novel series", "Dumas novel", "1844 novel",
    ]
    wiki = [f"River ({suffix})" for suffix in suffixes] + [
        "River (Part One)", "River (Part One) (novel)", "River (notes on a novel)",
        "River (novel) Revisited", "River",
    ]
    cat = pl.read_parquet(paths.PROC / "catalogue.parquet").sort("id").head(len(wiki))
    cat = cat.with_columns(
        pl.lit("River").alias("title"),
        pl.Series("wikipedia_en", wiki),
        pl.Series("authors", [["S. E. Hinton", "Jim Fyfe", "Jodi Picoult"]] * (len(wiki) - 1)
                  + [[]]),
    )
    writer = Writer(tmp_path, "shared")
    _shared(writer, cat)
    rows = json.loads((tmp_path / writer.groups["catalogue"][0]["path"]).read_bytes())
    assert [row[8] for row in rows] == [None] * len(suffixes) + [
        "River (Part One)", "River (Part One)", "River (notes on a novel)",
        "River (novel) Revisited", None,
    ]
    assert [row[3] for row in rows] == ["S. E. Hinton"] * (len(wiki) - 1) + [""]


def test_reviewed_overrides_in_export(tmp_path, inputs, monkeypatch, display_config):
    monkeypatch.setattr(paths, "CONFIG", display_config.parent)
    display_config.write_text(
        '[OL1W]\ntitle_en = "The Namesake"\nauthor_en = "Jhumpa Lahiri"\n'
        'cover_id = 0\nwhy = "Reviewed title, author and rejected image."\n'
        '[OL0W]\ncover_id = 4967658\nwhy = "Use the previous jacket."\n',
        encoding="utf-8",
    )
    source = paths.PROC / "catalogue.parquet"
    cat = pl.read_parquet(source).sort("id").with_columns(
        pl.when(pl.col("id") == 1).then(pl.lit("El Buen Nombre"))
        .otherwise(pl.col("title")).alias("title"),
        pl.lit("Another title (novel)").alias("wikipedia_en"),
    )
    cat.write_parquet(source)
    cache = paths.PROC / "covers-choice.parquet"
    cat.head(2).select("id", pl.lit(15118881).alias("cover_id")).write_parquet(cache)
    out = tmp_path / "export"
    manifest = export_site(("open",), inputs, out)
    part = next(e for e in manifest["catalogue"]["files"] if "/catalogue." in e["path"])
    rows = json.loads((out / part["path"]).read_bytes())
    assert rows[0][5] == 4967658
    assert rows[1][2:4] == ["El Buen Nombre", "Jhumpa Lahiri"]
    assert rows[1][5] is None
    assert rows[1][8] == "The Namesake"
    assert rows[2][8] == "Another title"
    assert pl.read_parquet(source).equals(cat)
    assert pl.read_parquet(cache)["cover_id"].to_list() == [15118881, 15118881]


@pytest.mark.parametrize(("table", "fields", "error"), [
    ("OL999999W", 'title_en = "Alias"\nwhy = "Reviewed."', "unknown catalogue work"),
    ("OL1W", 'title = "Alias"\nwhy = "Reviewed."', "unknown fields: title"),
    ("OL1W", 'author_en = "Author"', "why"),
    ("OL1W", 'cover_id = 0\nwhy = " "', "why"),
    ("OL1W", 'author_en = 2\nwhy = "Reviewed."', "author_en"),
    ("OL1W", 'title_en = ""\nwhy = "Reviewed."', "title_en"),
    ("OL1W", 'cover_id = true\nwhy = "Reviewed."', "cover_id"),
    ("OL1W", 'cover_id = -1\nwhy = "Reviewed."', "cover_id"),
])
def test_invalid_overrides_stop_export(tmp_path, inputs, monkeypatch, display_config,
                                       table, fields, error):
    monkeypatch.setattr(paths, "CONFIG", display_config.parent)
    display_config.write_text(f"[{table}]\n{fields}\n", encoding="utf-8")
    out = tmp_path / "export"
    with pytest.raises(ValueError, match=error) as caught:
        export_site(("open",), inputs, out)
    assert table in str(caught.value)
    assert display_config.name in str(caught.value)
    assert not (out / "manifest.json").exists()


def test_manifest_hashes_match_files(tmp_path, inputs):
    out, into = tmp_path / "export", tmp_path / "models"
    folder = paths.ART / "vectors"
    (folder / "open-finetuned.npy").rename(folder / "open-base.npy")
    inputs["open"]["params"]["vectors"] = "base"
    m = export_site(runs=inputs, out=out, into=into)
    assert m["versions"]["open"]["params"]["vectors"] == "base"
    assert m["versions"]["goodreads"]["params"]["vectors"] == "finetuned"
    q = wire.read_vec(out / m["versions"]["open"]["files"]["vec"][0]["path"])
    np.testing.assert_array_equal(q, quantize_int8(np.load(folder / "open-base.npy"))[0])
    lock = tmp_path / "lock.json"
    write_lock(m, "example", lock)
    for ref in json.loads(lock.read_bytes())["files"]:
        data = (into / ref["path"]).read_bytes()
        assert data == (out / ref["path"]).read_bytes()
        assert len(data) == ref["bytes"]
        assert hashlib.sha256(data).hexdigest() == ref["sha256"]
        if ref["path"] != "manifest.json":
            assert ref["sha256"][:10] in ref["path"]
        assert ref["url"].endswith("/example/" + ref["path"].replace("/", "__"))
    assert m["versions"]["open"]["files"]["pop"] != m["versions"]["goodreads"]["files"]["pop"]
    shared = {Path(r["path"]).name.split(".")[0]: r for r in m["catalogue"]["files"]}
    assert shared["isbn"]["path"].endswith(".03.bin") and shared["gr"]["bucket"] == 1
    assert "river|a rai" not in json.loads((out / shared["titlekey"]["path"]).read_bytes())
    shelves = json.loads((out / shared["shelves"]["path"]).read_bytes())
    assert [shelf["title"] for shelf in shelves] == [
        "Popular books published before 1950", "Nepali and South Asian books",
        "Popular books published since 2016",
    ]
    assert [shelf["rule"] for shelf in shelves] == [
        "Books that Open Library readers most often marked as read come first.",
        "Books with a Devanagari title or author, or with Nepal, Kathmandu, Nepali, Hindi, Indian "
        "or Indic literature, or India together with fiction, among their subjects.",
        "Books with the most entries in Open Library reading logs come first.",
    ]
    assert [shelf["ids"][0] for shelf in shelves] == [0, 71, 71]
    cat = pl.read_parquet(paths.PROC / "catalogue.parquet").sort("id").to_dicts()
    for shelf in shelves:
        ids = shelf["ids"]
        assert len(set(ids)) == len(ids) == len(shelf["facts"]) == 24
        assert len({cat[i]["authors"][0] for i in ids[:6]}) == 6
        assert all(isinstance(fact, str) and fact for fact in shelf["facts"])
    regional = shelves[1]
    assert regional["ranked_ids"] == [i for i in reversed(range(len(cat))) if i % 5]
    assert all(fact == "Subject: Valleys of NEPAL" for fact in regional["facts"])


def test_part_size_limit(tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    config = tmp_path / "wrangler.jsonc"
    config.write_text('// "routes": []\n{"assets":{},}', encoding="utf-8")
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    assert check_site(dist, config) == []
    with (dist / "large").open("wb") as stream:
        stream.truncate(25 << 20)
    assert any("large" in s and "25 MiB" in s for s in check_site(dist, config))
    models = tmp_path / "public/models"
    models.mkdir(parents=True)
    tracked = models / "manifest.json"
    tracked.write_bytes(b"{}")
    subprocess.run(["git", "-C", str(tmp_path), "add", "-f", str(tracked)], check=True)
    config.write_text('{"assets":{"run_worker_first":false}}', encoding="utf-8")
    problems = check_site(dist, config) == []
    assert not problems
    problems = check_site(dist, config)
    assert any("Tracked model" in p for p in problems)
    assert any("run_worker_first" in p for p in problems)


def test_old_manifest_files_kept_one_release(tmp_path, inputs):
    out, into = tmp_path / "export", tmp_path / "models"
    (paths.ART / "vectors/goodreads-finetuned.npy").unlink()

    def build():
        with pytest.warns(UserWarning, match="Skipping goodreads"):
            return export_site(runs=inputs, out=out, into=into, keep_previous=True)

    def catalog(m):
        return next(e["path"] for e in entries(m) if "/catalogue." in e["path"])

    first = catalog(build())
    path = paths.PROC / "catalogue.parquet"
    for i in (1, 2):
        cat = pl.read_parquet(path).with_columns(pl.lit(f"New title {i}").alias("title"))
        cat.write_parquet(path)
        m = build()
        assert first not in {e["path"] for e in entries(m, retained=False)}
        for directory in (out, into):
            assert (directory / first).exists() == (i == 1)
        lock = tmp_path / "lock.json"
        write_lock(m, "example", lock)
        assert (first in [e["path"] for e in json.loads(lock.read_bytes())["files"]]) == (i == 1)


def test_vec64_prefix_matches(tmp_path, inputs):
    out = tmp_path / "export"
    m = export_site(("open",), inputs, out)
    groups = m["versions"]["open"]["files"]
    q, scale = wire.read_vec(out / groups["vec64"][0]["path"], prefix=True)
    v = np.load(paths.ART / "vectors/open-finetuned.npy")
    expected, factors = quantize_int8(v[:, :64])
    np.testing.assert_array_equal(q, expected)
    np.testing.assert_array_equal(scale, factors)
    assert np.any(q != wire.read_vec(out / groups["vec"][0]["path"])[:, :64])


def test_shard_never_over_20mib():
    limit = 128
    matrix = csr_matrix(np.eye(40, dtype=np.float32))
    parts = list(wire.csr_parts(matrix, limit))
    assert len(parts) > 1
    end = 0
    for start, data in enumerate([]):
        raise AssertionError((start, data))
    for start, data in parts:
        rows = wire.unpack(data, "cf")[0]
        assert start == end and len(data) <= limit
        end += rows
    assert end == 40
    spans = list(wire.ranges(40, 12, limit))
    assert spans[0][0] == 0 and spans[-1][1] == 40
    assert all(32 + 12 * (b - a) <= limit for a, b in spans)


def test_parity_fixtures_written(tmp_path, inputs):
    out = tmp_path / "export"
    m = export_site(runs=inputs, out=out)
    dest = Path(__file__).parent / "fixtures/parity"
    dest.mkdir(parents=True, exist_ok=True)
    expected = {}
    for track, version in m["versions"].items():
        files = version["files"]

        def fixture(group):
            data = (out / files[group][0]["path"]).read_bytes()
            path = dest / f"{track}-{group}.bin"
            path.write_bytes(data)
            return path

        q = wire.read_vec(fixture("vec"))
        short, factors = wire.read_vec(fixture("vec64"), prefix=True)
        matrix = wire.read_csr(fixture("cf"))
        scale = np.frombuffer(fixture("vecscale").read_bytes(), "<f2", offset=32)
        counts = np.frombuffer(fixture("pop").read_bytes(), "<u2", offset=32)
        pop = counts.astype(np.float32) * (version["pop_max"] / 65535)
        params = {k: v for k, v in version["params"].items() if k not in ("cf", "vectors")}
        full = FusionWeights(**params)
        first = FusionWeights(**(params | {"dim": 64, "w_cf": 0}))
        profiles = []
        ids = np.arange(len(q))
        for i in range(20):
            profile = Profile(np.array([i, i + 1]), np.array([1.0 if i else -1]), np.array([])) if False else Profile(
                np.array([i, i + 1]), np.array([1.0 if i else -1.0, -0.5])
            )
            scores = fused_scores(profile, matrix, q, scale, pop, full)
            initial = fused_scores(profile, matrix, q, scale, pop, first)
            profiles.append({
                "items": profile.items.tolist(), "weights": profile.weights.tolist(),
                "first": ranked_ids(ids, initial, 50).tolist(),
                "full": ranked_ids(ids, scores, 50).tolist(),
            })
        expected[track] = {"params": params, "pop_max": version["pop_max"], "profiles": profiles}
    ref = next(e for e in m["catalogue"]["files"] if "/isbn." in e["path"])
    (dest / "isbn.bin").write_bytes((out / ref["path"]).read_bytes())
    expected["isbn"] = {str(ISBN): 0}
    (dest / "expected.json").write_bytes(json_bytes(expected))
    assert len(expected["open"]["profiles"][0]["full"]) == 50


def test_regional_fact_matches_whole_words_only():
    from pustak.export import _regional_fact

    assert _regional_fact("Pet Sematary", "Stephen King", ["Micmac Indians", "fiction"]) is None
    assert _regional_fact("Blood Meridian", "C. M.", ["Indians of North America", "Fiction"]) is None
    assert _regional_fact("All the Bright Places", "J. N.", ["Indiana, fiction"]) is None
    assert _regional_fact("A", "B", ["American Indian literature"]) is None
    assert _regional_fact("Meluha", "A. T.", ["India, fiction"]) == "Subject: India, fiction"
    assert _regional_fact("G", "", ["Indian Literature", "Fiction"]) == "Subject: Indian Literature"
    assert _regional_fact("K", "", ["Kathmandu (Nepal)"]) == "Subject: Kathmandu (Nepal)"
    assert _regional_fact("कामसूत्र", "", []) == "Title in Devanagari"
