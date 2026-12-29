"""Render the release README with uv run python scripts/render-readme.py.

Private Goodreads reader rows are absent from the public checkout. Use the published
paired comparisons (site/scripts/paper-tables.mjs) and the scoreboard's target verdict.
"""
import json
import re
import sys

from pustak import numbers
from pustak.paths import ROOT

docs = [ROOT / "README.md"]
if "--readers" in sys.argv:
    docs.extend((ROOT / "decks/src/reader").glob("*.md"))
values = numbers.resolve_tokens()
tables = json.loads((ROOT / "site/src/data/paper-tables.json").read_text())
for row in tables["goodreads"]:
    model = row["model"]
    interval = f"{row['delta']:+.4f} [{row['low']:.4f}, {row['high']:.4f}]"
    values.setdefault(f"sb:goodreads.{model}.delta_ci95", interval)
    values.setdefault("sb:goodreads.best_baseline.name", row["reference"])

status = re.search(r"^NOT MET: (.+)$", (ROOT / "SCOREBOARD.md").read_text(), re.M)
if status:
    values["sb:not_met_list"] = status[1]
# The public scoreboard preserves the paired result and the two source runs.
board = (ROOT / "SCOREBOARD.md").read_text().split("## goodreads\n")[1].split("\n## ")[0]
rows = {cells[0]: cells for line in board.splitlines() if line.startswith("| ")
        if len(cells := [c.strip() for c in line.strip("|").split("|")]) == 13}
hybrid = rows["pustak-hybrid"]
baseline = rows[hybrid[4]]
values.setdefault("sb:goodreads.gain_ci", values["sb:goodreads.pustak-hybrid.delta_ci95"])
values.setdefault("sb:goodreads.gain_vs_best_baseline",
                  f"{100 * float(hybrid[5].split()[0]) / float(baseline[3]):.1f}")
values.setdefault("run:goodreads.gain_ci", ", ".join((hybrid[-1], baseline[-1])))
for dest in docs:
    template = dest.with_suffix(".md.tmpl")
    for token in numbers.TOKEN.findall((template if template.exists() else dest).read_text()):
        if numbers.NOT_RUN.fullmatch(token):
            values.setdefault(token, "not run")
errors = numbers.fill(docs, values, check=False)
if errors:
    raise SystemExit("\n".join(errors))
