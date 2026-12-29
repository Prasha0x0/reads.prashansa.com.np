"""Render the release README with uv run python scripts/render-readme.py.

Private Goodreads reader rows are absent from the public checkout. Use the published
paired comparisons (site/scripts/paper-tables.mjs) and the scoreboard's target verdict.
"""
import json
import re

from pustak import numbers
from pustak.paths import ROOT

dest = ROOT / "README.md"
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
for token in numbers.TOKEN.findall(dest.with_suffix(".md.tmpl").read_text()):
    if numbers.NOT_RUN.fullmatch(token):
        values.setdefault(token, "not run")
errors = numbers.fill([dest], values, check=False)
if errors:
    raise SystemExit("\n".join(errors))
