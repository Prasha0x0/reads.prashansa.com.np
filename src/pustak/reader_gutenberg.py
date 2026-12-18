"""Match Project Gutenberg catalogue entries and convert pinned UTF-8 texts."""

from __future__ import annotations

import csv
import io
import json
import re
import time
import tomllib
from collections import defaultdict
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

import polars as pl

from pustak import reader_se as se

CATALOGUE = "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv"
DEFAULT_MIRROR = "https://aleph.pglaf.org/"
LICENSE = (
    "Public domain in the United States. Readers outside the United States should check "
    "the law of their country."
)
RDF = "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}"
DC = "{http://purl.org/dc/terms/}"
PG = "{http://www.gutenberg.org/2009/pgterms/}"
EXCLUDED = re.compile(
    r"\b(?:collections?|collected|antholog(?:y|ies)|omnibus|complete works|volumes?|"
    r"vols?\.?|parts?|abridg(?:ed|ement|ment)|selected (?:works|stories|poems))\b", re.I,
)
DATES = re.compile(r",\s*(?:ca\.\s*)?(?:\d{3,4}\??)?\s*[-–]\s*(?:\d{3,4}\??)?\s*$")
MARKER = re.compile(
    r"^\s*\*{3}\s*(START|END)\s+OF\s+(?:THE|THIS)\s+PROJECT\s+GUTENBERG\s+"
    r"E(?:-| )?BOOK\b[^\n]*?\*{3}\s*$", re.I,
)
REFERENCE = re.compile(r"\b(?:Project\s+Gutenberg|Gutenberg[\s\-‐‑–]*tm)\b", re.I)
CREDIT = re.compile(r"^\s*(?:produced by|transcribed by|e[- ]text prepared by)\b", re.I)
HEADING = re.compile(
    r"(?:(?:chapter|book|part)(?:\s+(?:\d+|[ivxlcdm]+|[a-z]+(?:-[a-z]+)?))?"
    r"(?:[.: -]+.{0,64})?|[ivxlcdm]+[.)]?)", re.I,
)
ITALIC = re.compile(r"(?<!\w)_([^\n_]+?)_(?!\w)")
NUMBERED = re.compile(r"^(chapter|part|book)\s+(\d+|[ivxlcdm]+|[a-z]+(?:-[a-z]+)?)\b", re.I)
PAGE_NUMBER = re.compile(r"(?:(?:[ \t]*\.){2,}[ \t]*|[ \t]{2,})\d+$")
CONTENTS = {"contents", "table of contents"}


def author_name(value: str) -> str:
    name = DATES.sub("", value.strip())
    if "," in name:
        last, first = name.split(",", 1)
        return se.clean(f"{first} {last}")
    return name


def english(value: str) -> bool:
    return value.strip().lower().split("-")[0] in {"en", "eng", "english"}


def select(data: bytes, catalogue: pl.DataFrame, covered: set[str]) -> list[dict]:
    by_key = defaultdict(dict)
    for row in catalogue.iter_rows(named=True):
        title = se.exact_key(row["title"])
        if not title:
            continue
        for author in row["authors"] or []:
            key = se.normalized(author_name(author or ""))
            if key:
                by_key[title, key][row["work"]] = row

    stream = io.StringIO(data.decode("utf-8-sig"), newline="")
    records = csv.DictReader(stream)
    required = {"Text#", "Type", "Title", "Language", "Authors"}
    if not required.issubset(records.fieldnames or ()):
        raise ValueError("Incomplete pg_catalog.csv header")
    winners = {}
    for entry in records:
        title = se.clean(entry["Title"] or "")
        byline = entry["Authors"] or ""
        if (
            entry["Type"].strip().casefold() != "text" or not english(entry["Language"])
            or re.search(r"[;|\n]", byline) or EXCLUDED.search(title)
            or not re.fullmatch(r"[1-9]\d*", entry["Text#"], re.ASCII)
        ):
            continue
        name = author_name(byline)
        if not name or "," in name or se.normalized(name) in {"various", "anonymous", "unknown"}:
            continue
        matches = by_key.get((se.exact_key(title), se.normalized(name)), {})
        if len(matches) != 1:
            continue
        row, = matches.values()
        work = row["work"]
        if work in covered or EXCLUDED.search(row["title"]):
            continue
        langs = row.get("langs") or []
        if langs and not all(english(lang or "") for lang in langs):
            continue
        ebook = int(entry["Text#"])
        count = entry.get("Downloads") or entry.get("Download Count") or ""
        count = count.strip().replace(",", "")
        rank = (-int(count) if count.isascii() and count.isdigit() else 1, ebook)
        if work not in winners or rank < winners[work][0]:
            popularity = sum(row.get(k) or 0 for k in ("pop_ratings", "pop_readlog", "pop_lists"))
            winners[work] = rank, {
                "work": work, "title": title, "authors": [name], "ebook": ebook,
                "popularity": popularity,
            }
    return sorted((r for _, r in winners.values()), key=lambda r: (-r["popularity"], r["work"]))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class MirrorUnavailable(OSError):
    pass


class Forbidden(RuntimeError):
    pass


def retry_delay(header: str, attempt: int) -> float:
    delay = 2.0 ** (attempt + 1)
    if header.isascii() and header.isdigit():
        return max(delay, int(header))
    if header:
        try:
            date = parsedate_to_datetime(header)
            return max(delay, (date - datetime.now(UTC)).total_seconds())
        except (TypeError, ValueError, OverflowError):
            pass
    return delay


class Client:
    def __init__(self, mirrors: list[str], raw: Path, agent: str):
        if not isinstance(mirrors, list) or not mirrors:
            raise ValueError("Configure at least one Gutenberg mirror")
        self.mirrors = []
        for mirror in mirrors:
            url = urlsplit(mirror)
            host = (url.hostname or "").lower().rstrip(".")
            if (
                url.scheme != "https" or not host or host in {"gutenberg.org", "www.gutenberg.org"}
                or url.username is not None or url.password is not None or url.query or url.fragment
            ):
                raise ValueError("Expected an HTTPS mirror base URL")
            self.mirrors.append(mirror.rstrip("/") + "/")
        self.raw = raw
        self.agent = agent
        self.opener = build_opener(NoRedirect())

    @classmethod
    def from_config(cls, path: Path, raw: Path) -> Client:
        with path.open("rb") as stream:
            config = tomllib.load(stream)
        mirrors = config.get("reader", {}).get("gutenberg", {}).get("mirrors", [DEFAULT_MIRROR])
        return cls(mirrors, raw, config["client"]["user_agent"])

    def download(self, url: str) -> bytes:
        import fcntl

        request = Request(url, headers={"User-Agent": self.agent})
        self.raw.mkdir(parents=True, exist_ok=True)
        with (self.raw / ".requests").open("a+b") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            lock.seek(0)
            last = float(lock.read() or b"0")
            for attempt in range(5):
                time.sleep(max(0, min(2, last + 2 - time.time())))
                last = time.time()
                lock.seek(0)
                lock.truncate()
                lock.write(str(last).encode("ascii"))
                lock.flush()
                try:
                    with self.opener.open(request, timeout=60) as response:
                        if response.status != 200:
                            raise MirrorUnavailable(f"HTTP {response.status}")
                        return response.read()
                except HTTPError as exc:
                    status = exc.code
                    retry = exc.headers.get("Retry-After", "")
                    exc.close()
                    if status == 403:
                        raise Forbidden("HTTP 403. Gutenberg access stopped.") from exc
                    if status in {404, 410}:
                        raise FileNotFoundError(f"HTTP {status}") from exc
                    if status != 429 and not 500 <= status < 600:
                        raise MirrorUnavailable(f"HTTP {status}") from exc
                except (URLError, TimeoutError, ConnectionError) as exc:
                    raise MirrorUnavailable("Mirror connection failed") from exc
                if attempt < 4:
                    time.sleep(retry_delay(retry, attempt))
            raise MirrorUnavailable(f"Retries exhausted after HTTP {status}")

    def file(self, ebook: int, suffix: str) -> bytes:
        missing = True
        for base in self.mirrors:
            try:
                return self.download(f"{base}cache/epub/{ebook}/pg{ebook}.{suffix}")
            except FileNotFoundError:
                continue
            except MirrorUnavailable:
                missing = False
        if missing:
            raise FileNotFoundError(f"Missing {suffix} on all configured mirrors")
        raise MirrorUnavailable(f"Could not verify {ebook}.{suffix} on a configured mirror")


def store(raw: Path, data: bytes) -> str:
    sha = se.digest(data)
    directory = raw / "sha256"
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / sha
    if not target.is_file() or se.digest(target.read_bytes()) != sha:
        se.atomic_write(target, data)
    return sha


def load(raw: Path, sha: str) -> bytes:
    if not re.fullmatch("[0-9a-f]{64}", sha):
        raise ValueError("Invalid Gutenberg content hash")
    data = (raw / "sha256" / sha).read_bytes()
    if se.digest(data) != sha:
        raise ValueError("Gutenberg cache digest mismatch")
    return data


def check_rdf(data: bytes, ebook: int) -> None:
    root = se.xml(data)
    records = root.findall(PG + "ebook")
    if len(records) != 1:
        raise se.InvalidEdition("missing or ambiguous RDF ebook")
    record = records[0]
    if urlsplit(record.get(RDF + "about", "")).path.lstrip("/") != f"ebooks/{ebook}":
        raise se.InvalidEdition("RDF ebook id mismatch")
    rights = [se.clean("".join(n.itertext())) for n in record.findall(DC + "rights")]
    if not rights or any(r != "Public domain in the USA." for r in rights):
        raise se.InvalidEdition("unsupported rights")
    for prop in ("rights", "license", "description"):
        for node in record.findall(DC + prop):
            value = " ".join([*node.itertext(), *node.attrib.values()])
            if re.search(r"copyright|permission", value, re.I):
                raise se.InvalidEdition("rights restriction")
    for file in record.findall(f"{DC}hasFormat/{PG}file"):
        path = urlsplit(file.get(RDF + "about", "")).path
        if path not in {
            f"/cache/epub/{ebook}/pg{ebook}.txt", f"/ebooks/{ebook}.txt.utf-8",
        }:
            continue
        for mime in file.findall(f"{DC}format//{RDF}value"):
            media = re.sub(r"\s+", "", mime.text or "").lower()
            if media in {"text/plain", "text/plain;charset=utf-8"}:
                return
    raise se.InvalidEdition("missing UTF-8 plain text format")


def fetch_edition(client: Client, raw: Path, row: dict, snapshot: str) -> dict:
    ebook = row["ebook"]
    directory = raw / "snapshots" / snapshot
    directory.mkdir(parents=True, exist_ok=True)
    pinfile = directory / f"{ebook}.json"
    pin = json.loads(pinfile.read_bytes()) if pinfile.exists() else {}

    def obtain(role: str, suffix: str) -> bytes:
        if role in pin:
            try:
                return load(raw, pin[role])
            except FileNotFoundError:
                pass
        data = client.file(ebook, suffix)
        pin[role] = store(raw, data)
        se.atomic_write(pinfile, se.compact(pin))
        return data

    check_rdf(obtain("rdf", "rdf"), ebook)
    obtain("text", "txt")
    return pin


def runs(text: str) -> list[dict]:
    result = []
    start = 0
    for match in ITALIC.finditer(text):
        if match.start() > start:
            result.append({"s": text[start:match.start()]})
        result.append({"s": match[1], "i": True})
        start = match.end()
    if start < len(text):
        result.append({"s": text[start:]})
    return result


def body(data: bytes) -> str:
    try:
        lines = data.decode("utf-8-sig").splitlines()
    except UnicodeDecodeError as exc:
        raise se.InvalidEdition("invalid UTF-8 text") from exc
    markers = [(i, m[1].upper()) for i, line in enumerate(lines) if (m := MARKER.fullmatch(line))]
    if [kind for _, kind in markers] != ["START", "END"]:
        raise se.InvalidEdition("missing or ambiguous text boundaries")
    return "\n".join(lines[markers[0][0] + 1:markers[1][0]])


def clean_lines(lines: list[str]) -> list[str]:
    text = "\n".join(lines)
    if not REFERENCE.search(text):
        return lines
    removed = set()
    for match in REFERENCE.finditer(text):
        first = text.count("\n", 0, match.start())
        removed.update(range(first, first + match[0].count("\n") + 1))
    return [line for i, line in enumerate(lines) if i not in removed]


def entry_key(line: str) -> str:
    label = PAGE_NUMBER.sub("", line.strip()).strip()
    numbered = NUMBERED.match(label)
    if numbered:
        return f"{numbered[1].casefold()} {numbered[2].casefold()}"
    return se.normalized(label)


def reading_lines(text: str, row: dict) -> tuple[list[str], set[str]]:
    """Find the opening heading and retain listed titles for chapter splitting."""
    lines = text.splitlines()
    title_page = {se.normalized(row["title"]), "by"}
    for author in row["authors"]:
        title_page.update((se.normalized(author), se.normalized("by " + author)))

    entries: set[str] = set()
    listed = False
    start = 0
    first_heading = None
    last_label = None
    first_prose = len(lines)
    for index, raw in enumerate(lines):
        label = raw.strip()
        if not label:
            continue
        if len(label) > 160:
            first_prose = index
            break
        name = se.normalized(label)
        if name in CONTENTS:
            listed = True
            entries.clear()
            first_heading = None
            last_label = None
            start = index + 1
            continue
        if name in title_page:
            if not listed and first_heading is None:
                start = index + 1
            continue
        if CREDIT.match(label) and not listed and first_heading is None:
            continue

        key = entry_key(label)
        paginated = PAGE_NUMBER.search(label) is not None
        if not paginated and key in entries and (listed or len(entries) >= 2):
            return lines[index:], entries

        heading = HEADING.fullmatch(label) is not None or label.isupper()
        if not (paginated or heading or (label[:1].isupper() and label[-1] not in '.!?"”')):
            first_prose = index
            break
        if key:
            entries.add(key)
        last_label = None if paginated else index
        if heading and not paginated and first_heading is None:
            first_heading = index

    if listed:
        # A table can abbreviate titles. The final unpaginated heading immediately
        # before prose can still introduce the body when its spelling differs.
        if last_label is not None and first_prose < len(lines):
            return lines[last_label:], entries
        for candidate_index in range(first_prose, len(lines)):
            label = lines[candidate_index].strip()
            if 0 < len(label) <= 100 and (
                entry_key(label) in entries or HEADING.fullmatch(label)
            ):
                return lines[candidate_index:], entries
        raise se.InvalidEdition("missing body after contents")

    if first_heading is not None:
        start = first_heading
    elif start:
        for candidate_index in range(start, len(lines)):
            label = lines[candidate_index].strip()
            if re.fullmatch(r"(?:chapter|book|part)\s+(?:1|i|one)\b.*", label, re.I):
                start = candidate_index
                break
    return lines[start:], set()


def convert(data: bytes, row: dict) -> tuple[bytes, int]:
    physical, contents_titles = reading_lines(body(data), row)
    blocks = []
    paragraph: list[str] = []
    words = 0

    def flush() -> None:
        nonlocal paragraph, words
        if not paragraph:
            return
        cleaned = clean_lines(paragraph)
        paragraph = []
        if not cleaned:
            return
        text = se.clean(" ".join(cleaned))
        words += len(text.split())
        if len(cleaned) > 1 and all(
            line[:1].isspace() and len(line.strip()) <= 65 for line in cleaned
        ):
            blocks.append(("verse", [line.strip() for line in cleaned]))
        else:
            blocks.append(("p", text))

    credit = False
    for i, raw in enumerate(physical):
        label = raw.strip()
        if not label:
            flush()
            credit = False
            continue
        if not blocks and not paragraph and CREDIT.match(label):
            credit = True
        if credit:
            continue
        standalone = not paragraph and (i + 1 == len(physical) or not physical[i + 1].strip())
        heading = len(label) <= 100 and (
            entry_key(label) in contents_titles
            or (not paragraph and HEADING.fullmatch(label) is not None)
            or (standalone and label.isupper())
        )
        if heading and not REFERENCE.search(label):
            flush()
            blocks.append(("h2", label))
        else:
            paragraph.append(raw.rstrip())
    flush()
    if not words:
        raise se.InvalidEdition("empty book body")

    structured = any(kind == "h2" for kind, _ in blocks)
    chapters = []
    part_words = 0

    def chapter(title: str) -> None:
        nonlocal part_words
        chapters.append({"id": f"ch-{len(chapters) + 1}", "title": title, "blocks": []})
        part_words = 0

    for kind, value in blocks:
        if kind == "h2":
            chapter(value)
        elif not chapters:
            chapter("Part 1")
        if kind == "verse":
            count = sum(len(line.split()) for line in value)
            content = [runs(line) for line in value]
        else:
            count = len(value.split())
            content = runs(value)
        if not structured and part_words and part_words + count > 4000:
            chapter(f"Part {len(chapters) + 1}")
        chapters[-1]["blocks"].append({"t": kind, "runs": content})
        part_words += count

    ebook = row["ebook"]
    url = f"https://www.gutenberg.org/ebooks/{ebook}"
    note = (
        "Pustak removed the Project Gutenberg licence and references as the Project "
        f"Gutenberg licence allows. Source edition: {url}"
    )
    book = {
        "schema": 1, "work": row["work"], "title": row["title"], "authors": row["authors"],
        "language": "en", "chapters": chapters,
        "source": {"name": "Project Gutenberg", "url": url, "ebook": ebook, "license": LICENSE},
        "end": {
            "colophon": [{"t": "p", "runs": [{"s": note}]}],
            "uncopyright": [{"t": "p", "runs": [{"s": LICENSE}]}],
        },
    }
    encoded = se.compact(book)
    if len(encoded) > se.LIMIT:
        raise se.InvalidEdition("edition exceeds 1 MiB")
    return encoded, words
