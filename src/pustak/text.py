from __future__ import annotations

import re
import unicodedata
from html.parser import HTMLParser


def _words(s: str) -> str:
    chars = (c if unicodedata.category(c)[0] in "LNM" else " " for c in s)
    return " ".join("".join(chars).split())


def norm_title(s: str | None) -> str:
    s = unicodedata.normalize("NFKC", s or "").lower().strip()
    s = re.sub(r"\s*\([^()]*#[^()]*\)$", "", s)
    return _words(re.sub(r"^(?:the|an|a)\s+", "", s))


def norm_author(s: str | None) -> str:
    s = unicodedata.normalize("NFKC", s or "").lower()
    if s.count(",") == 1:
        last, first = s.split(",")
        s = f"{first} {last}"
    return _words(s)


class _PlainText(HTMLParser):
    paragraphs = {"p", "div", "li", "blockquote", "h1", "h2", "h3", "section"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.hidden = 0

    def handle_starttag(self, tag: str, attrs: list) -> None:
        if tag in {"script", "style"}:
            self.hidden += 1
        elif tag in self.paragraphs:
            self.parts.append("\n\n")
        elif tag == "br":
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in {"script", "style"}:
            self.hidden = max(0, self.hidden - 1)
        elif tag in self.paragraphs:
            self.parts.append("\n\n")

    def handle_data(self, data: str) -> None:
        if not self.hidden:
            self.parts.append(data)


def clean_description(s: str | None) -> str:
    if not s:
        return ""
    if "<" in s or "&" in s:
        parser = _PlainText()
        try:
            parser.feed(s)
            parser.close()
        except AssertionError:
            # HTMLParser can reject malformed marked sections in old descriptions.
            from html import unescape

            s = unescape(re.sub(r"<[^>]*>", "", s))
        else:
            s = "".join(parser.parts)

    s = s.replace("\r\n", "\n").replace("\r", "\n")
    s = re.split(r"(?im)^[ \t]*-{3,}[ \t]*\n\s*(?:also contained in|contains):", s)[0]
    s = re.sub(r"(?m)^[ \t]*-{3,}[ \t]*$", "", s)
    s = re.sub(r"(?m)^[ \t]*\[[^\]\n]+\]:[ \t]*\S+.*$", "", s)
    s = re.sub(r"\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)", r"\1", s)
    s = re.sub(r"\[([^\]\n]*)\]\[[^\]\n]*\]", r"\1", s)
    s = re.sub(r"(?is)\s*\(\s*source(?:\s*:\s*[^()]*(?:\([^()]*\)[^()]*)*)?\s*\)\s*$", "", s)
    s = re.sub(r"(\*{1,3}|__)(?=\S)(.+?)(?<=\S)\1", r"\2", s, flags=re.S)
    s = "\n".join(" ".join(line.split()) for line in s.split("\n"))
    s = re.sub(r"\n{3,}", "\n\n", s).strip()
    return s if re.search(r"[^\s*_#>\[\]()\-`]", s) else ""


_ADMIN = re.compile(
    r"^(?:accessible book|protected daisy|in library|lending library|overdrive|"
    r"large type books|open library staff picks|nyt:|long now manual|"
    r"internet archive wishlist|[a-z][a-z0-9_-]*:)",
    re.I,
)
_AUTHORITY = re.compile(r"\(OCoLC\)|fst0|fast \(", re.I)
_CLASSIFICATION = re.compile(r"^[A-Z]{1,3}\d")
_LIFE_DATES = re.compile(r"\d{4}-(?:\d{4})?\s*$")


def _discard_subject(value: str) -> bool:
    return bool(
        _ADMIN.match(value)
        or _AUTHORITY.search(value)
        or _CLASSIFICATION.match(value)
        or _LIFE_DATES.search(value)
        or sum(char.isdigit() for char in value) * 2 > len(value)
        or (value.casefold().startswith("children's books/") and len(value) >= 40)
    )


def clean_subjects(values: list[str] | None) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for raw in values or ():
        value = (raw or "").strip()
        if not value or _discard_subject(value):
            continue
        bisac = " / " in value
        if bisac:
            value = value.rsplit(" / ", 1)[1].strip()
        first, comma, _ = value.partition(",")
        parts = [value]
        if comma and first.strip().casefold() in {"fiction", "juvenile fiction"}:
            parts = value.split(",")
        for part in parts:
            part = part.strip()
            if not 3 <= len(part) <= 60 or _discard_subject(part):
                continue
            if bisac or part.isupper():
                part = part.capitalize()
            key = part.casefold()
            if key not in seen:
                seen.add(key)
                result.append(part)
                if len(result) == 12:
                    return result
    return result


def work_text(row: dict, max_chars: int = 2000) -> str:
    lines = []
    title = ": ".join(s.strip() for s in (row.get("title"), row.get("subtitle")) if s and s.strip())
    topics = [*(row.get("genres") or []), *(row.get("subjects") or [])]
    for label, value in (
        ("Title", title),
        ("By", ", ".join(s for s in row.get("authors") or [] if s)),
        ("Series", row.get("series")),
        ("Year", row.get("year")),
        ("Genres", ", ".join([s for s in topics if s][:12])),
    ):
        if value:
            lines.append(f"{label}: {value}")
    description = row.get("description") or ""
    limit = max(0, max_chars)
    if len(description) > limit:
        cut = description[:limit]
        if not description[limit].isspace():
            cut = re.sub(r"\S+$", "", cut)
        description = cut.rstrip()
    return "\n\n".join(part for part in ("\n".join(lines), description) if part)
