"""Select, fetch and convert pinned Standard Ebooks editions."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import time
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.parse import quote, unquote, urlsplit
from urllib.request import Request, urlopen

import polars as pl
from lxml import etree

from pustak import paths
from pustak.runs import start_run

LIMIT = 1 << 20
BUDGET = 60_000_000
BOOKS = 150
PACKAGE = "src/epub/content.opf"
LICENSE = (
    "CC0 1.0 for Standard Ebooks contributions; the underlying text is in the "
    "public domain in the United States"
)
DC = "{http://purl.org/dc/elements/1.1/}"
OPF = "{http://www.idpf.org/2007/opf}"
EPUB = "{http://www.idpf.org/2007/ops}type"
XHTML = "{http://www.w3.org/1999/xhtml}"
SHA = re.compile(r"[0-9a-f]{40}")
REPO = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
SKIP = {"cover", "loi", "toc"}
FRONT = {
    "frontmatter", "titlepage", "halftitlepage", "epigraph", "dedication",
    "preface", "introduction", "foreword", "imprint", "toc",
}
HEADINGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
SECTIONS = {"article", "section"}
CONTENTS = {"contents", "table of contents"}
FRONT_ID = "front-matter-"
SCHEMA = {
    "repo": pl.String, "commit": pl.String, "work": pl.String, "title": pl.String,
    "authors": pl.List(pl.String), "wikipedia": pl.String, "words": pl.Int64,
    "match_method": pl.String, "gutenberg_ids": pl.List(pl.Int64),
    "decision": pl.String, "reason": pl.String,
}


class InvalidEdition(ValueError):
    pass


def compact(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def xml(data: bytes) -> etree._Element:
    parser = etree.XMLParser(
        resolve_entities=False, load_dtd=False, no_network=True, remove_comments=True,
        remove_pis=True, recover=False,
    )
    try:
        node = etree.fromstring(data, parser)
    except etree.XMLSyntaxError as exc:
        raise InvalidEdition("invalid XML") from exc
    info = node.getroottree().docinfo
    # XHTML5 commonly declares <!DOCTYPE html> without an external or internal subset.
    if info.system_url or info.public_id or (
        info.internalDTD is not None and (
            info.internalDTD.entities() or info.internalDTD.elements()
        )
    ) or any(isinstance(item, etree._Entity) for item in node.iter()):
        raise InvalidEdition("unsupported DTD")
    return node


def clean(text: str) -> str:
    return " ".join(text.split())


def wikipedia(value: str | None, *, catalogue: bool = False) -> str:
    """Return a canonical English article URL, preserving case after the first letter."""
    value = (value or "").strip()
    if catalogue and "://" not in value:
        title = value
    else:
        url = urlsplit(value)
        if url.scheme not in {"http", "https"} or url.netloc.lower() not in {
            "en.wikipedia.org", "en.m.wikipedia.org",
        } or not url.path.startswith("/wiki/") or url.query:
            return ""
        title = unquote(url.path[6:])
    title = clean(unicodedata.normalize("NFC", title).replace("_", " "))
    if not title:
        return ""
    title = title[0].upper() + title[1:]
    return "https://en.wikipedia.org/wiki/" + quote(title.replace(" ", "_"), safe="/")


def metadata(package: etree._Element) -> dict:
    meta = package.find(OPF + "metadata")
    if meta is None:
        raise InvalidEdition("missing package metadata")

    def values(tag: str) -> list[str]:
        return [clean(n.text or "") for n in meta.findall(DC + tag) if clean(n.text or "")]

    props = defaultdict(list)
    for node in meta.findall(OPF + "meta"):
        props[node.get("refines", ""), node.get("property", "")].append(clean(node.text or ""))
    authors = []
    for node in meta.findall(DC + "creator"):
        roles = props.get(("#" + node.get("id", ""), "role"), [])
        if node.get(OPF + "role"):
            roles = [*roles, node.get(OPF + "role")]
        if (not roles or "aut" in roles) and clean(node.text or ""):
            authors.append(clean(node.text))
    title = next(iter(values("title")), "")
    for node in meta.findall(DC + "title"):
        if "main" in props.get(("#" + node.get("id", ""), "title-type"), []):
            title = clean(node.text or "")
            break
    links = [
        link for (ref, prop), links in props.items() if not ref
        and (prop == "se:url.encyclopedia.wikipedia" or prop.startswith("se:url.vocabulary."))
        for link in links
    ]
    links.extend(
        node.get("href", "") for node in meta.findall(OPF + "link")
        if node.get("refines") is None and "schema:sameAs" in node.get("rel", "").split()
    )
    pages = sorted({url for link in links if (url := wikipedia(link))})
    ids = []
    for link in values("source"):
        match = re.fullmatch(
            r"https?://(?:www\.)?gutenberg\.org/(?:ebooks|etext)/(\d+)/?", link
        )
        if match:
            ids.append(int(match[1]))
    words = next(iter(props.get(("", "se:word-count"), [])), "0")
    if not words.isascii() or not words.isdigit():
        raise InvalidEdition("invalid word count")
    urls = [item.removeprefix("url:") for item in values("identifier")]
    url = next((u for u in urls if re.fullmatch(
        r"https://standardebooks\.org/ebooks/(?:[a-z0-9-]+/)+[a-z0-9-]+", u
    )), "")
    return {
        "title": title, "authors": authors, "languages": values("language"), "pages": pages,
        "links": links, "gutenberg": list(dict.fromkeys(ids)), "words": int(words), "url": url,
    }


def normalized(value: str) -> str:
    return " ".join(re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", value).casefold()))


def exact_key(value: str | None) -> str:
    text = unicodedata.normalize("NFKC", value or "").casefold()
    words = "".join(c for c in text if not unicodedata.category(c).startswith("P")).split()
    if words and words[0] in {"the", "a", "an"}:
        words = words[1:]
    return " ".join(words)


def surnames(names: Iterable[str]) -> set[str]:
    result = set()
    for name in names:
        tokens = normalized((name or "").split(",")[0]).split()
        while tokens and tokens[-1] in {"jr", "sr", "ii", "iii", "iv"}:
            tokens.pop()
        if tokens:
            result.add(tokens[-1])
    return result


def match_editions(editions: Iterable[dict], catalogue: pl.DataFrame) -> pl.DataFrame:
    by_page = defaultdict(list)
    by_title_author = defaultdict(set)
    popularity = {}
    for row in catalogue.iter_rows(named=True):
        work = row["work"]
        title = row["title"] or ""
        authors = row["authors"] or []
        page = wikipedia(row["wikipedia_en"], catalogue=True)
        if page:
            by_page[page].append((work, normalized(title), surnames(authors)))
        title_key = exact_key(title)
        if title_key:
            for author in authors:
                if name := exact_key(author):
                    by_title_author[title_key, name].add(work)
        popularity[work] = sum(
            row.get(key) or 0 for key in ("pop_ratings", "pop_readlog", "pop_lists")
        )

    rows = []
    claims = Counter()
    edges = []
    repos_by_edition: dict[str, set[str]] = defaultdict(set)
    for edition in editions:
        pages = sorted({url for p in edition.get("pages", []) if (url := wikipedia(p))})
        row = {
            "repo": edition["repo"], "commit": edition["commit"], "work": None,
            "title": edition.get("title", ""), "authors": edition.get("authors", []),
            "wikipedia": next(iter(pages), ""), "words": edition.get("words", 0),
            "gutenberg_ids": edition.get("gutenberg", []), "match_method": None,
            "decision": "rejected", "reason": edition.get("error", ""),
        }
        matches = set()
        edition_url = ""
        langs = edition.get("languages", [])
        if row["reason"]:
            pass
        elif not langs or any(lang.lower().split("-")[0] != "en" for lang in langs):
            row["reason"] = "non-English or missing language"
        else:
            edition_url = edition.get("url", "")
            if edition_url:
                repos_by_edition[edition_url].add(row["repo"])
            title = normalized(row["title"])
            names = surnames(row["authors"])
            for page in pages:
                for work, other, candidate_names in by_page.get(page, ()):
                    if title and other and (
                        f" {title} " in f" {other} " or f" {other} " in f" {title} "
                    ) and names & candidate_names:
                        matches.add(work)
                        row["wikipedia"] = page
            if matches:
                row["match_method"] = "wikipedia"
            else:
                title_key = exact_key(row["title"])
                for author in row["authors"]:
                    matches.update(by_title_author.get((title_key, exact_key(author)), ()))
                if matches:
                    row["match_method"] = "title-author"
                elif any(page in by_page for page in pages):
                    row["reason"] = "Wikipedia title or author mismatch; no exact title-author match"
                else:
                    row["reason"] = "no Wikipedia or exact title-author match"
        claims.update(matches)
        rows.append(row)
        edges.append((matches, edition_url))

    for row, (works, edition_url) in zip(rows, edges, strict=True):
        if len(works) == 1:
            row["work"], = works
        if len(works) > 1:
            row["reason"] = "several catalogue works"
        elif (edition_url and len(repos_by_edition[edition_url]) > 1) or (
            works and claims[row["work"]] > 1
        ):
            row["reason"] = "several repositories"
        elif works:
            reason = (
                "Wikipedia, title and author" if row["match_method"] == "wikipedia"
                else "exact title and full author name"
            )
            row.update(decision="admitted", reason=reason)
    rows.sort(key=lambda r: (
        r["decision"] != "admitted", -popularity.get(r["work"], 0), r["work"] or "", r["repo"]
    ))
    for row in rows[BOOKS:]:
        if row["decision"] == "admitted":
            row.update(decision="excluded", reason="edition count limit")
    return pl.DataFrame(rows, schema=SCHEMA)


def git(directory: Path, *args: str) -> bytes:
    return subprocess.run(
        ["git", "-C", str(directory), *args], check=True, stdout=subprocess.PIPE,
    ).stdout


def valid_pin(repo: str, commit: str) -> None:
    if not REPO.fullmatch(repo) or not SHA.fullmatch(commit):
        raise ValueError("invalid Standard Ebooks pin")


class Requests:
    def __init__(self) -> None:
        self.last = 0.0

    def call(self, operation: Callable):
        for attempt in range(6):
            time.sleep(max(0.0, self.last + 0.5 - time.monotonic()))
            self.last = time.monotonic()
            try:
                return operation()
            except HTTPError as exc:
                status = exc.code
                retry = exc.headers.get("Retry-After", "0")
            except subprocess.CalledProcessError as exc:
                match = re.search(r"HTTP (\d{3})", exc.stderr or "")
                status = int(match[1]) if match else 0
                retry = "0"
                if not status:
                    raise
            if status != 429 and not 500 <= status < 600:
                if status == 404:
                    raise FileNotFoundError("HTTP 404")
                raise RuntimeError(f"source request failed with HTTP {status}")
            if attempt == 5:
                raise RuntimeError(f"source retries exhausted after HTTP {status}")
            time.sleep(max(2**attempt, int(retry) if retry.isdigit() else 0))


def discover() -> Iterable[dict]:
    requests = Requests()

    def api(*args: str):
        return json.loads(requests.call(lambda: subprocess.run(
            ["gh", "api", *args], capture_output=True, encoding="utf-8", check=True,
        ).stdout))

    pages = api("--paginate", "orgs/standardebooks/repos?per_page=100", "--slurp")
    repos = {r["name"]: r for page in pages for r in page if not r["fork"] and not r["archived"]}
    for repo, record in sorted(repos.items()):
        if repo in {"tools", "web", "manual"} or not REPO.fullmatch(repo):
            continue
        branch = quote(record["default_branch"], safe="")
        commit = api(f"repos/standardebooks/{repo}/commits/{branch}")["sha"]
        valid_pin(repo, commit)
        cache = paths.RAW / "standardebooks-opf" / repo / f"{commit}.opf"
        url = f"https://raw.githubusercontent.com/standardebooks/{repo}/{commit}/{PACKAGE}"

        def download(url: str = url) -> bytes:
            with urlopen(Request(url, headers={"User-Agent": "pustak-build"}), timeout=60) as f:
                return f.read(4 * LIMIT + 1)

        try:
            if not cache.is_file():
                data = requests.call(download)
                if len(data) > 4 * LIMIT:
                    raise InvalidEdition("oversize OPF")
                cache.parent.mkdir(parents=True, exist_ok=True)
                atomic_write(cache, data)
            details = metadata(xml(cache.read_bytes()))
        except FileNotFoundError:
            continue
        except InvalidEdition as exc:
            details = {"error": str(exc)}
        yield {"repo": repo, "commit": commit, **details}


def atomic_write(path: Path, data: bytes) -> None:
    with TemporaryDirectory(dir=path.parent) as tmp:
        staging = Path(tmp) / "pending"
        staging.write_bytes(data)
        staging.replace(path)


def fetch(repo: str, commit: str, root: Path) -> None:
    valid_pin(repo, commit)
    root.mkdir(parents=True, exist_ok=True)
    target = root / repo
    url = f"https://github.com/standardebooks/{repo}.git"

    def checkout(directory: Path) -> None:
        git(directory, "fetch", "--no-tags", "--depth=1", url, commit)
        git(directory, "checkout", "--detach", commit)

    if target.exists():
        if git(target, "rev-parse", "HEAD").decode("ascii").strip() != commit:
            checkout(target)
        return
    with TemporaryDirectory(dir=root) as tmp:
        directory = Path(tmp) / repo
        directory.mkdir()
        git(directory, "init", "--quiet")
        git(directory, "remote", "add", "origin", url)
        checkout(directory)
        directory.rename(target)


def spine_path(href: str) -> str:
    decoded = unquote(href)
    if not decoded or any(c in decoded for c in "\\:?#\0") or any(
        p in {"", ".", ".."} for p in decoded.split("/")
    ):
        raise InvalidEdition("unsafe spine path")
    return "src/epub/" + decoded


def tag(node: etree._Element) -> str:
    return etree.QName(node).localname


def terms(node: etree._Element) -> set[str]:
    return set(node.get(EPUB, "").split()) | set(node.get("class", "").split())


def hidden(node: etree._Element) -> bool:
    return tag(node) in {
        "img", "image", "picture", "svg", "table", "script", "style", "form", "audio", "video",
        "nav",
    } or bool(terms(node) & {"toc", "landmarks", "page-list", "loi"}) or (
        tag(node) == "a" and (
            "noteref" in terms(node) or re.search(r"(?:^|/)endnotes\.xhtml#", node.get("href", ""))
        )
    )


def lines(node: etree._Element) -> list[list[dict]]:
    result: list[list[dict]] = [[]]

    def append(text: str | None, flags: dict) -> None:
        if not text:
            return
        runs = result[-1]
        text = re.sub(r"[\t\r\n ]+", " ", text)
        if not runs or runs[-1]["s"].endswith(" "):
            text = text.lstrip(" ")
        if text:
            if runs and runs[-1].keys() == {"s", *flags}:
                runs[-1]["s"] += text
            else:
                runs.append({"s": text, **flags})

    def visit(item: etree._Element, inherited: dict) -> None:
        if hidden(item):
            return
        kind = tag(item)
        if kind == "br":
            result.append([])
            return
        flags = inherited.copy()
        if kind in {"i", "em", "cite"}:
            flags["i"] = True
        if kind in {"b", "strong"}:
            flags["b"] = True
        if terms(item) & {"small-caps", "smallcaps", "se:name.publication.newspaper"}:
            flags["sc"] = True
        append(item.text, flags)
        for child in item:
            visit(child, flags)
            append(child.tail, flags)

    visit(node, {})
    for runs in result:
        if runs:
            runs[-1]["s"] = runs[-1]["s"].rstrip(" ")
            if not runs[-1]["s"]:
                runs.pop()
    return result


def section_blocks(body: etree._Element, default: str) -> Iterable[tuple]:
    containers = {
        "body", "article", "aside", "section", "main", "div", "blockquote", "header", "footer",
        "hgroup", "figure", "ol", "ul", "dl", "address",
    }
    block_tags = containers | HEADINGS | {"li", "dt", "dd", "figcaption", "p", "hr", "nav"}

    def visit(node: etree._Element, owner: etree._Element, matter: str, quoted: bool, verse: bool):
        kind = tag(node)
        if hidden(node):
            return
        flags = terms(node)
        if kind in SECTIONS | {"body", "main", "div", "aside"}:
            if flags & FRONT:
                matter = "front"
            elif "backmatter" in flags:
                matter = "back"
            elif "bodymatter" in flags:
                matter = "body"
        if kind in SECTIONS:
            # A wrapper without its own heading belongs to the enclosing chapter.
            if flags & (FRONT | {"chapter", "z3998:fiction", "part", "backmatter"}) or any(
                tag(child) in HEADINGS | {"header", "hgroup"} for child in node
            ):
                owner = node
        quoted |= kind == "blockquote"
        verse |= bool(flags & {"verse", "z3998:verse", "z3998:poem", "z3998:song", "poem"})
        if kind == "hr":
            yield owner, matter, {"t": "hr", "runs": []}
            return
        if kind in containers and any(tag(child) in block_tags for child in node):
            if clean(node.text or "") or any(clean(child.tail or "") for child in node):
                raise InvalidEdition("mixed block content")
            contents = False
            for child in node:
                child_kind = tag(child)
                if child_kind in HEADINGS:
                    contents = normalized("".join(child.itertext())) in CONTENTS
                elif child_kind in SECTIONS:
                    contents = False
                if not contents:
                    yield from visit(child, owner, matter, quoted, verse)
            return
        content = lines(node)
        if not any(content):
            return
        if kind in HEADINGS:
            typ = "h2" if kind in {"h1", "h2"} else "h3"
        elif verse or (kind == "p" and len(content) > 1 and node.find(XHTML + "span") is not None):
            yield owner, matter, {"t": "verse", "runs": content}
            return
        else:
            typ = "quote" if quoted else "p"
        runs = []
        for line in content:
            if line:
                if runs:
                    runs.append({"s": " "})
                runs.extend(line)
        yield owner, matter, {"t": typ, "runs": runs}

    yield from visit(body, body, default, False, False)


def blocks(body: etree._Element) -> list[dict]:
    return [block for _, _, block in section_blocks(body, "body")]


def convert(read: Callable[[str], bytes], row: dict) -> bytes:
    package = xml(read(PACKAGE))
    meta = metadata(package)
    if not meta["url"] or not meta["languages"]:
        raise InvalidEdition("missing edition identifier or language")
    items = {}
    for item in package.findall(f"{OPF}manifest/{OPF}item"):
        key = item.get("id")
        if key in items:
            raise InvalidEdition("duplicate manifest id")
        items[key] = item
        if Path(unquote(item.get("href", ""))).stem == "endnotes":
            raise InvalidEdition("endnotes")
    groups = {"body": [], "back": [], "front": []}
    end = {}
    images = 0
    seen = set()
    used_ids = set()
    for ref in package.findall(f"{OPF}spine/{OPF}itemref"):
        key = ref.get("idref")
        if key not in items or key in seen:
            raise InvalidEdition("missing or repeated spine item")
        seen.add(key)
        item = items[key]
        path = spine_path(item.get("href", ""))
        name = Path(path).stem
        if name in SKIP or "nav" in item.get("properties", "").split():
            continue
        if item.get("media-type") != "application/xhtml+xml":
            raise InvalidEdition("unsupported spine media type")
        doc = xml(read(path))
        body = doc.find(XHTML + "body")
        if body is None:
            raise InvalidEdition("missing XHTML body")
        flags = {token for node in body.iter() for token in terms(node)}
        if flags & {"endnotes", "endnote", "footnotes", "footnote"}:
            raise InvalidEdition("endnotes")
        if name in {"colophon", "uncopyright"}:
            end[name] = blocks(body)
            continue
        default = "front" if name in FRONT else "body"
        if default == "body" and not terms(body) & FRONT:
            tags = Counter(
                tag(node) for node in body.iter()
                if not any(hidden(parent) for parent in node.iterancestors() if parent is not body)
                and not any(terms(parent) & FRONT for parent in (node, *node.iterancestors()))
            )
            images += tags["img"] + tags["svg"] + tags["object"]
            if tags["table"] or images > 3:
                raise InvalidEdition("body table" if tags["table"] else "body image limit")

        from itertools import groupby

        chunks = groupby(section_blocks(body, default), key=lambda entry: entry[:2])
        for number, ((owner, matter), entries) in enumerate(chunks, 1):
            content = [block for _, _, block in entries]
            if matter == "body" and all(b["t"] in {"h2", "h3", "hr"} for b in content):
                continue
            heading = next((
                clean("".join(r["s"] for r in b["runs"])) for b in content if b["t"] in {"h2", "h3"}
            ), "")
            chapter_id = key if number == 1 else f"{key}-{owner.get('id') or number}"
            if matter == "front":
                chapter_id = FRONT_ID + chapter_id
            elif chapter_id.startswith(FRONT_ID):
                chapter_id = "body-" + chapter_id
            base = chapter_id
            suffix = 2
            while chapter_id in used_ids or (chapter_id != key and chapter_id in items):
                chapter_id = f"{base}-{suffix}"
                suffix += 1
            used_ids.add(chapter_id)
            groups[matter].append({"id": chapter_id, "title": heading, "blocks": content})
    if not groups["body"] or not all(end.get(name) for name in ("colophon", "uncopyright")):
        raise InvalidEdition("incomplete edition or end matter")
    chapters = groups["body"] + groups["back"] + groups["front"]
    for index, chapter in enumerate(chapters, 1):
        if not chapter["title"]:
            chapter["title"] = f"Part {index}"
    book = {
        "schema": 1, "work": row["work"], "title": meta["title"], "authors": meta["authors"],
        "language": meta["languages"][0], "chapters": chapters, "end": end,
        "source": {
            "name": "Standard Ebooks", "url": meta["url"], "repo": row["repo"],
            "commit": row["commit"], "license": LICENSE,
        },
    }
    data = compact(book)
    if len(data) > LIMIT:
        raise InvalidEdition("edition exceeds 1 MiB")
    return data


def build(rows: Iterable[dict], root: Path, dest: Path, run_id: str, pins: str) -> dict:
    dest.mkdir(parents=True, exist_ok=True)
    books = {}
    total = 0
    skipped = Counter()
    for row in rows:
        repo, commit = row["repo"], row["commit"]
        valid_pin(repo, commit)
        directory = root / repo
        if git(directory, "rev-parse", "HEAD").decode("ascii").strip() != commit:
            raise ValueError(f"Run reader fetch for {repo}")

        def read(path: str, directory: Path = directory, commit: str = commit) -> bytes:
            try:
                return git(directory, "cat-file", "blob", f"{commit}:{path}")
            except subprocess.CalledProcessError as exc:
                raise InvalidEdition(f"missing pinned file {path}") from exc

        try:
            data = convert(read, row)
        except InvalidEdition as exc:
            skipped[str(exc)] += 1
            print(f"Skipped {repo}: {exc}")
            continue
        if total + len(data) > BUDGET or len(books) >= BOOKS:
            break
        sha = digest(data)
        atomic_write(dest / f"{sha}.json", data)
        books[row["work"]] = {"sha256": sha, "words": row["words"], "title": row["title"]}
        total += len(data)
    atomic_write(dest / "index.json", compact({"books": books, "runs": [run_id], "pins": pins}))
    return {"books": len(books), "bytes": total, "skipped": dict(skipped)}


def export_reader(writer, proc: Path, works: set[str]) -> dict | None:
    directory = proc / "reader"
    index = directory / "index.json"
    if not index.exists():
        return None
    catalog = json.loads(index.read_bytes())
    pins = proc / "reader-editions.parquet"
    if catalog["pins"] != digest(pins.read_bytes()):
        raise ValueError("Run reader build for the current pins")
    books = {}
    for work, entry in catalog["books"].items():
        sha = entry["sha256"]
        if work not in works or not re.fullmatch("[0-9a-f]{64}", sha):
            raise ValueError("invalid reader index")
        data = (directory / f"{sha}.json").read_bytes()
        if digest(data) != sha or len(data) > LIMIT:
            raise ValueError(f"invalid reader book {work}")
        books[work] = writer.put("book", data, "json", words=entry["words"], title=entry["title"])
    return {"schema": 1, "books": books, "runs": catalog["runs"]} if books else None


def cli_reader(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak reader")
    parser.add_argument("action", choices=("select", "fetch", "build"))
    action = parser.parse_args(argv).action
    proc = paths.PROC
    pins = proc / "reader-editions.parquet"
    raw = paths.RAW / "standardebooks"
    source = proc / "catalogue.parquet" if action == "select" else pins
    with start_run("reader", "open", action, "data", {"schema": 1}) as run:
        with source.open("rb") as stream:
            checksum = hashlib.file_digest(stream, "sha256").hexdigest()
        run.log(input_sha256=checksum)
        if action == "select":
            table = match_editions(discover(), pl.read_parquet(source))
            with TemporaryDirectory(dir=proc) as tmp:
                staged = Path(tmp) / pins.name
                table.write_parquet(staged)
                staged.replace(pins)
            counts = dict(Counter(table["decision"]))
            print(json.dumps(counts, sort_keys=True))
            run.log(decisions=counts)
        else:
            rows = pl.read_parquet(pins).filter(pl.col("decision") == "admitted")
            if action == "fetch":
                for row in rows.iter_rows(named=True):
                    fetch(row["repo"], row["commit"], raw)
                run.log(repositories=rows.height)
            else:
                metrics = build(rows.iter_rows(named=True), raw, proc / "reader", run.id, checksum)
                print(json.dumps(metrics, sort_keys=True))
                run.log(**metrics)
    return 0
