"""Rebuild a deck's reader text in the seed's current slide order.

Usage (from the project root):
    uv run python -I decks/tools/merge_reader.py <deck> [parts_name ...]

Reads decks/src/reader/<deck>.md (blocks "## Slide N: <title>") and each
decks/src/parts/<parts_name>.md (blocks "## <title>"), then writes decks/src/reader/<deck>.md
again with one "## Slide N: <title>" block per seed slide, numbered in the seed's order. Part
openers ("# Part: <section>") are kept; a new section gets the opener in OPENERS below. Fails
if any seed slide has no text.
"""
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import reader  # noqa: E402  (reuses load_seed and parse_reader)

ROOT = Path(__file__).resolve().parents[1]

OPENERS = {
    "The basics behind it": (
        "If tables, SQL, pipelines and servers are new to you, this short part gives you the "
        "basics with the same five orders. If you already work with data, skip ahead to the next "
        "part."),
    "If you missed the explainer": (
        "These two pages recap the explainer talk: how the shop's five orders become a chart, and "
        "the few words the rest of this document uses."),
    "For engineers: data correctness": (
        "This part is for engineers who will change the code. It gives the exact rules behind the "
        "main slides: what the next run reads after each kind of failure, how Silver writes, how a "
        "changed or deleted row is found, and when quality checks are skipped."),
    "For engineers: running and changing it": (
        "This part covers what an engineer needs when a run fails or the code changes: retries, two "
        "workers on one connection, saved Gold queries, the realtime path, schema changes, and how "
        "to inspect a run before you replay it."),
    "For leads and engineers": (
        "This part gives the detail behind the decision: why the findings are ranked as they are, "
        "what we do if week one reproduces data loss, the readiness checklist, the staffing and "
        "cost estimates, the rules for judging an improvement, and the order of work after day 30."),
}


def norm(t):
    return re.sub(r"\s+", " ", t or "").strip().lower()


def parts_blocks(name):
    text = (ROOT / "src" / "parts" / f"{name}.md").read_text(encoding="utf-8")
    out, title, buf = {}, None, []
    for line in text.splitlines():
        m = re.match(r"^##\s+(.+?)\s*$", line)
        if m:
            if title is not None:
                out[norm(title)] = "\n".join(buf).strip()
            title, buf = m.group(1), []
        else:
            buf.append(line)
    if title is not None:
        out[norm(title)] = "\n".join(buf).strip()
    return out


def main():
    deck = sys.argv[1]
    path = ROOT / "src" / "reader" / f"{deck}.md"
    text = path.read_text(encoding="utf-8")
    intro, parts, slides = reader.parse_reader(text)
    titles = dict(re.findall(r"^##\s+Slide\s+(\d+):\s*(.+?)\s*$", text, re.M))
    by_title = {norm(titles[str(n)]): body for n, body in slides.items()}
    for name in sys.argv[2:]:
        by_title.update(parts_blocks(name))
    seed = reader.load_seed(deck)
    out = ["# Introduction", "", intro, ""]
    n, missing = 0, []
    for sec in seed["sections"]:
        opener = parts.get(sec["title"]) or OPENERS.get(sec["title"], "")
        out += [f"# Part: {sec['title']}", "", opener, ""]
        for s in sec["slides"]:
            n += 1
            body = by_title.get(norm(s["title"]))
            if body is None:
                missing.append(f"{n}: {s['title']}")
                body = ""
            out += [f"## Slide {n}: {s['title']}", "", body, ""]
    if missing:
        raise SystemExit("no reader text for: " + "; ".join(missing))
    path.write_text("\n".join(out).rstrip() + "\n", encoding="utf-8", newline="\n")
    print("wrote", path, f"({n} slide blocks)")


if __name__ == "__main__":
    main()
