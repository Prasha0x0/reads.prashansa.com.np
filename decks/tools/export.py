"""Export a deck: slide PDF and PNG renders through PowerPoint (COM), then the two companions.

Usage (from the project root):
    uv run --with pywin32 --with pymupdf --with python-pptx --with markdown python -I decks/tools/export.py decks/explainer.pptx

Writes next to the deck:
- <name>.pdf        the reader edition (reader.py): each slide with its full reader text
                    from decks/src/reader/<name>.md
- <name>-slides.pdf the slides only, one per page
- <name>-notes.pdf  the presenter handout (handout.py): each slide with its speaker notes
Writes PNG renders to decks/render/<name>/slide-NN.png (1600 x 900). Needs PowerPoint on
Windows. Opens the deck read-only and always quits PowerPoint.
"""
import sys
from pathlib import Path

import win32com.client

sys.path.insert(0, str(Path(__file__).resolve().parent))
import handout  # noqa: E402

PDF = 2            # ppFixedFormatTypePDF
INTENT_PRINT = 2   # ppFixedFormatIntentPrint
NO_FRAME = 0       # msoFalse
HANDOUT_ORDER = 1  # ppPrintHandoutVerticalFirst
SLIDES = 1         # ppPrintOutputSlides
HIDDEN = 0         # msoFalse: do not include hidden slides
ALL = 1            # ppPrintAll


def main():
    deck = Path(sys.argv[1]).resolve()
    name = deck.stem
    render = deck.parent / "render" / name
    app = win32com.client.Dispatch("PowerPoint.Application")
    pres = app.Presentations.Open(str(deck), True, False, False)
    try:
        count = pres.Slides.Count
        pres.PrintOptions.Ranges.ClearAll()
        # A PrintRange object must be passed through COM even with ppPrintAll.
        rng = pres.PrintOptions.Ranges.Add(1, count)
        out = deck.with_name(name + "-slides.pdf")
        pres.ExportAsFixedFormat(str(out), PDF, INTENT_PRINT, NO_FRAME, HANDOUT_ORDER,
                                 SLIDES, HIDDEN, rng, ALL)
        print("wrote", out)
        render.mkdir(parents=True, exist_ok=True)
        for old in render.glob("slide-*.png"):
            old.unlink()
        for i in range(1, count + 1):
            pres.Slides.Item(i).Export(str(render / f"slide-{i:02d}.png"), "PNG", 1600, 900)
        print(f"wrote {count} PNG files to", render)
    finally:
        pres.Close()
        app.Quit()
    sys.argv = [sys.argv[0], str(deck)]
    handout.main()
    if (deck.parent / "src" / "reader" / f"{name}.md").exists():
        import reader
        sys.argv = [sys.argv[0], name]
        reader.main()
    else:
        print("no reader text in decks/src/reader/; reader edition not built")


if __name__ == "__main__":
    main()
