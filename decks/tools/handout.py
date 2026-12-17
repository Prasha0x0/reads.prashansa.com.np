"""Build a study handout PDF: one A4 page per slide, the slide render on top, its notes below.

Usage (from the project root, after export.py has written the PNG renders):
    uv run --with pymupdf --with python-pptx python -I decks/tools/handout.py decks/explainer.pptx

Reads the speaker notes from the .pptx and the renders from decks/render/<name>/slide-NN.png.
Writes decks/<name>-notes.pdf. PowerPoint's own notes-page export is not used, because the
notes master that pptxgenjs writes shows one cut-off line and no slide image.
"""
import sys
from pathlib import Path

import pymupdf
from pptx import Presentation

PAGE_W, PAGE_H = 595, 842          # A4 portrait, points
MARGIN = 42
FONT_DIR = Path("C:/Windows/Fonts")
BODY_FONT = FONT_DIR / "calibri.ttf"
BOLD_FONT = FONT_DIR / "calibrib.ttf"
INK = (0.12, 0.16, 0.20)           # 1F2A33
MUTED = (0.37, 0.42, 0.47)         # 5E6B78


def slide_texts(pptx_path):
    pres = Presentation(str(pptx_path))
    out = []
    for slide in pres.slides:
        title = ""
        if slide.shapes.title is not None and slide.shapes.title.has_text_frame:
            title = slide.shapes.title.text_frame.text.strip()
        notes = ""
        if slide.has_notes_slide:
            notes = slide.notes_slide.notes_text_frame.text.strip()
        out.append((title, notes))
    return out


def fit_text(page, rect, text, fontfile, sizes):
    """Insert text at the largest size that fits; return the size used."""
    for size in sizes:
        shape = page.new_shape()
        left = shape.insert_textbox(rect, text, fontsize=size, fontname="body",
                                    fontfile=str(fontfile), color=INK, lineheight=1.3)
        if left >= 0:
            shape.commit()
            return size
    # Last resort: smallest size, text may be clipped; report it.
    page.insert_textbox(rect, text, fontsize=sizes[-1], fontname="body",
                        fontfile=str(fontfile), color=INK, lineheight=1.25)
    return -sizes[-1]


def main():
    deck = Path(sys.argv[1]).resolve()
    name = deck.stem
    render = deck.parent / "render" / name
    texts = slide_texts(deck)
    images = sorted(render.glob("slide-*.png"))
    if len(images) != len(texts):
        raise SystemExit(f"{len(images)} renders but {len(texts)} slides: run export.py first")
    doc = pymupdf.open()
    img_w = PAGE_W - 2 * MARGIN
    img_h = img_w * 9 / 16
    clipped = []
    for i, ((title, notes), img) in enumerate(zip(texts, images), 1):
        page = doc.new_page(width=PAGE_W, height=PAGE_H)
        top = MARGIN
        page.insert_image(pymupdf.Rect(MARGIN, top, MARGIN + img_w, top + img_h), filename=str(img))
        page.draw_rect(pymupdf.Rect(MARGIN, top, MARGIN + img_w, top + img_h), color=(0.85, 0.87, 0.89), width=0.6)
        y = top + img_h + 18
        page.insert_text((MARGIN, y), f"Slide {i}", fontsize=9, fontname="bold",
                         fontfile=str(BOLD_FONT), color=MUTED)
        if title:
            page.insert_textbox(pymupdf.Rect(MARGIN, y + 6, PAGE_W - MARGIN, y + 48), title,
                                fontsize=14, fontname="bold", fontfile=str(BOLD_FONT), color=INK)
        body = pymupdf.Rect(MARGIN, y + 46, PAGE_W - MARGIN, PAGE_H - MARGIN - 14)
        used = fit_text(page, body, notes or "(no speaker notes)", BODY_FONT, [12, 11.5, 11, 10.5, 10, 9.5, 9])
        if used < 0:
            clipped.append(i)
        page.insert_text((PAGE_W - MARGIN - 40, PAGE_H - MARGIN + 4), f"{i} / {len(texts)}", fontsize=8,
                         fontname="body", fontfile=str(BODY_FONT), color=MUTED)
    out = deck.with_name(name + "-notes.pdf")
    doc.save(str(out), garbage=3, deflate=True)
    print("wrote", out, f"({len(texts)} pages)")
    if clipped:
        print("WARNING: notes clipped on slides", clipped)


if __name__ == "__main__":
    main()
