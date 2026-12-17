"""Build the reader edition of a deck: a reader-friendly PDF that complements the slides.

Usage (from the project root, after export.py has written the PNG renders):
    uv run --with pymupdf --with markdown --with python-pptx python -I decks/tools/reader.py explainer

Inputs, all from the same seed folder:
- decks/src/seeds/<deck>.js         the deck seed (title, subtitle, byline, slide titles)
- decks/src/reader/<deck>.md        the reader text: "# Introduction", "# Part: <section>",
                                    and one "## Slide N: <title>" block per slide
- decks/render/<deck>/slide-NN.png  the slide renders
Output: decks/<deck>.pdf (A4 portrait). A cover, the introduction, then for each part an
opening page and, for each slide, the slide image followed by its reader text. Text that does
not fit flows onto the next page. PDF bookmarks list the parts and slides.
"""
import html
import json
import re
import subprocess
import sys
from pathlib import Path

import markdown
import pymupdf

ROOT = Path(__file__).resolve().parents[1]
PAGE = pymupdf.paper_rect("a4")
MARGIN = 56
CONTENT = pymupdf.Rect(MARGIN, MARGIN, PAGE.width - MARGIN, PAGE.height - MARGIN - 18)
INK, MUTED, AMBER = (0.12, 0.16, 0.20), (0.37, 0.42, 0.47), (0.89, 0.61, 0.18)

CSS = """
* { font-family: sans-serif; color: #1F2A33; }
body { font-size: 11.5pt; line-height: 1.45; }
p { margin-top: 0; margin-bottom: 7pt; }
ul { margin-top: 0; margin-bottom: 7pt; }
li { margin-bottom: 3pt; }
h1 { font-size: 22pt; font-weight: bold; margin-bottom: 10pt; }
h2 { font-size: 15pt; font-weight: bold; margin-top: 8pt; margin-bottom: 6pt; }
.kicker { font-size: 9pt; color: #5E6B78; font-weight: bold; margin-bottom: 2pt; }
.lead { font-size: 12.5pt; color: #39474F; }
code { font-family: monospace; font-size: 9.5pt; color: #39474F; }
strong { font-weight: bold; }
blockquote { background-color: #EEF2F5; margin-left: 0; margin-right: 0; margin-top: 4pt;
             margin-bottom: 8pt; padding: 7pt 10pt 3pt 10pt; font-size: 10.5pt; }
blockquote p { margin-bottom: 4pt; }
"""


def load_seed(deck):
    """Read the seed through Node, so the JS module is evaluated exactly as build.js does."""
    script = (
        "const s=require(process.argv[1]);"
        "const out={title:s.title,subtitle:s.subtitle,sections:[]};"
        "for(const sec of s.sections){out.sections.push({title:sec.title,"
        "slides:sec.slides.map(x=>({type:x.type,title:x.title||x.headline||'',"
        "subtitle:x.subtitle||'',byline:x.byline||'',date:x.date||''}))});}"
        "process.stdout.write(JSON.stringify(out));"
    )
    seed_path = ROOT / "src" / "seeds" / f"{deck}.js"
    raw = subprocess.run(["node", "-e", script, str(seed_path)], capture_output=True, text=True,
                         check=True).stdout
    return json.loads(raw)


def parse_reader(text):
    """Split the reader Markdown into the introduction, part openers and slide blocks."""
    intro, parts, slides = "", {}, {}
    current = None
    buf = []

    def flush():
        if current is None:
            return
        kind, key = current
        body = "\n".join(buf).strip()
        if kind == "intro":
            nonlocal intro
            intro = body
        elif kind == "part":
            parts[key] = body
        else:
            slides[key] = body

    for line in text.splitlines():
        m_intro = re.match(r"^#\s+Introduction\s*$", line)
        m_part = re.match(r"^#\s+Part:\s*(.+?)\s*$", line)
        m_slide = re.match(r"^##\s+Slide\s+(\d+):\s*(.+?)\s*$", line)
        if m_intro or m_part or m_slide:
            flush()
            buf = []
            if m_intro:
                current = ("intro", None)
            elif m_part:
                current = ("part", m_part.group(1))
            else:
                current = ("slide", int(m_slide.group(1)))
            continue
        buf.append(line)
    flush()
    return intro, parts, slides


def norm(text):
    return re.sub(r"\s+", " ", (text or "")).strip().lower()


def map_renders(deck, flat, render_count):
    """Map each seed slide to the rendered slide numbers it produced.

    The library can split one long table over several slides, so the deck can have more slides
    than the seed. Continuation slides repeat the seed slide's title. Match the first text of each
    rendered slide (from the .pptx) to the seed titles in order."""
    from pptx import Presentation

    if render_count == len(flat):
        return [[i] for i in range(1, len(flat) + 1)]
    firsts = []
    for slide in Presentation(str(ROOT / f"{deck}.pptx")).slides:
        texts = [sh.text_frame.text for sh in slide.shapes if sh.has_text_frame and sh.text_frame.text.strip()]
        firsts.append(" ".join(texts))
    groups, j = [[] for _ in flat], 0
    for i, text in enumerate(firsts, 1):
        here = norm(text)
        if j < len(flat) and norm(flat[j][1]["title"]) in here:
            groups[j].append(i)
            j += 1
        elif j > 0 and norm(flat[j - 1][1]["title"]) in here:
            groups[j - 1].append(i)   # a continuation slide
        elif j < len(flat):
            groups[j].append(i)       # no title match: keep the order
            j += 1
        else:
            groups[-1].append(i)
    if any(not g for g in groups) or sum(len(g) for g in groups) != render_count:
        raise SystemExit("could not map the rendered slides to the seed slides; run export.py first")
    return groups


def md(text):
    return markdown.markdown(text, extensions=["sane_lists"])


class Writer:
    """Places HTML stories on pages and keeps track of page numbers for bookmarks."""

    def __init__(self, path, archive):
        self.writer = pymupdf.DocumentWriter(str(path))
        self.archive = archive
        self.pages = 0

    def place(self, body_html, first_rect=None):
        """Start a new page and flow the story; continue on new pages as needed.
        Returns the 1-based page number where it started."""
        story = pymupdf.Story(html=body_html, user_css=CSS, archive=self.archive)
        start = self.pages + 1
        rect = first_rect or CONTENT
        more = 1
        while more:
            device = self.writer.begin_page(PAGE)
            self.pages += 1
            more, _ = story.place(rect)
            story.draw(device)
            self.writer.end_page()
            rect = CONTENT
        return start

    def close(self):
        self.writer.close()


def main():
    deck = sys.argv[1]
    seed = load_seed(deck)
    reader_path = ROOT / "src" / "reader" / f"{deck}.md"
    intro, parts, slide_text = parse_reader(reader_path.read_text(encoding="utf-8"))
    render = ROOT / "render" / deck
    images = sorted(render.glob("slide-*.png"))
    flat = [(sec["title"], s) for sec in seed["sections"] for s in sec["slides"]]
    groups = map_renders(deck, flat, len(images))
    missing = [i for i in range(1, len(flat) + 1) if i not in slide_text]
    if missing:
        raise SystemExit(f"reader text missing for slides {missing}")

    out = ROOT / f"{deck}.pdf"
    tmp = ROOT / f".{deck}.reader.tmp.pdf"
    w = Writer(tmp, pymupdf.Archive(str(render)))
    toc = []
    first = flat[0][1]

    cover = (
        f"<p class='kicker'>READER EDITION</p><h1>{html.escape(seed.get('title') or first['title'])}</h1>"
        f"<p class='lead'>{html.escape(first.get('subtitle') or '')}</p>"
        f"<p>{html.escape(first.get('byline') or '')}<br/>{html.escape(first.get('date') or '')}</p>"
        "<p class='lead'>This document goes with the slides. Each page shows one slide and explains it in "
        "full, so you can read it on your own, before or after the talk.</p>"
        "<img src='slide-01.png' width='483'/>"
    )
    toc.append([1, "Cover", w.place(cover)])
    if intro:
        toc.append([1, "Introduction", w.place("<h1>Introduction</h1>" + md(intro))])

    seen_parts = set()
    width = int(CONTENT.width * 0.84)  # a slightly smaller image leaves room for the text on the same page
    for n, (section, s) in enumerate(flat, 1):
        head = ""
        new_part = section not in seen_parts
        if new_part:
            # The part opener goes at the top of the page of the part's first slide.
            seen_parts.add(section)
            head = (f"<p class='kicker'>PART</p><h1>{html.escape(section)}</h1>"
                    + md(parts.get(section, "")))
        title = s["title"] or f"Slide {n}"
        shown = groups[n - 1]   # 1-based numbers of the rendered slides for this seed slide
        label_n = (f"SLIDE {shown[0]}" if len(shown) == 1
                   else f"SLIDES {shown[0]} TO {shown[-1]}")
        imgs = "".join(f"<img src='slide-{k:02d}.png' width='{width}'/>" for k in shown)
        block = (
            head + f"<p class='kicker'>{label_n}</p>" + imgs
            + f"<h2>{html.escape(title)}</h2>" + md(slide_text[n])
        )
        page = w.place(block)
        if new_part:
            toc.append([1, section, page])
        toc.append([2, f"{shown[0]}. {title}", page])
    w.close()
    del w

    # Footer, page numbers and bookmarks. Read the file into memory so Windows can delete it.
    doc = pymupdf.open("pdf", tmp.read_bytes())
    label = seed.get("title") or first["title"]
    for i, page in enumerate(doc, 1):
        if i == 1:
            continue
        page.insert_text((MARGIN, PAGE.height - MARGIN + 8), f"{label}  ·  reader edition",
                         fontsize=8, color=MUTED)
        page.insert_text((PAGE.width - MARGIN - 30, PAGE.height - MARGIN + 8), f"{i} / {len(doc)}",
                         fontsize=8, color=MUTED)
    doc.set_toc(toc)
    doc.set_metadata({"title": f"{label} (reader edition)", "author": first.get("byline") or ""})
    doc.save(str(out), garbage=3, deflate=True)
    doc.close()
    try:
        tmp.unlink()
    except PermissionError:
        print("note: could not delete", tmp, "(still open); it is git-ignored")
    print("wrote", out, f"({len(flat)} slides)")


if __name__ == "__main__":
    main()
