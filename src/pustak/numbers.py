"""Publish measurements in documents and on the how page.

Use {{sb:track.model.metric}} for a test result. The base and finetuned model
aliases select the text encoders. cold_recall@50 selects the cold-items eval.
best_baseline, gain_vs_best_baseline and gain_ci use the M1 comparison.
Slider keys use track.gems or track.variety, then low, mid or high and a metric.
track.m5.policy gives hit@10. Site keys use site.target.metric or reference.metric.
budget, catalogue, finetune and track.ratings_sample contain measured build facts.
Use run: in place of sb: for the contributing run IDs and link: for release URLs.

Edit the templates. README.md.tmpl renders to README.md and explainer.tmpl.js
renders to explainer.js. The first fill preserves a token-bearing source as a
template if it has none yet. Check mode compares the rendered text without writing.
"""

from __future__ import annotations

import argparse
import glob
import json
import math
import re
import sys
import tomllib
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from tempfile import TemporaryDirectory

from pustak import scoreboard as board
from pustak.metrics import bootstrap_diff
from pustak.paths import CONFIG, ROOT, RUNS

TOKEN = re.compile(r"\{\{((?:sb|run|link):[^{}\r\n]+)\}\}")
NOT_RUN = re.compile(r"sb:(?:open|goodreads)\.(?:sansa|sasrec|ease)\.[\w@.]+")
ACCURACY = (
    "ndcg@20", "ndcg@50", "recall@20", "recall@50", "coverage@50",
    "long_tail@50", "novelty@50", "ild@50",
)
MODELS = {"textknn-base": "base", "textknn-finetuned": "finetuned"}


def _ids(runs: list[dict]) -> str:
    return ", ".join(dict.fromkeys(r["id"] for r in runs))


@dataclass
class Publication:
    values: dict[str, str] = field(default_factory=dict)
    tracks: dict[str, dict] = field(default_factory=dict)

    def put(self, key: str, value: str, runs: list[dict]) -> None:
        self.values["sb:" + key] = value
        if runs:
            self.values["run:" + key] = _ids(runs)


def _models(pub: Publication, e: board.Evidence, track: str, m1: dict, m2: dict) -> None:
    groups = e.eval_groups(track, "test")
    scores = {}
    for (model, subset), runs in groups.items():
        latest = max(runs, key=lambda r: (r["finished"], r["id"]))
        names = [model, MODELS[model]] if model in MODELS else [model]
        metrics = board._metrics(latest)
        for metric in ACCURACY if subset == "all" else ("recall@50",):
            if subset not in ("all", "cold_items"):
                continue
            try:
                value = board._number(metrics, metric)
            except ValueError:
                continue
            key = "long_tail_share" if metric == "long_tail@50" else metric
            if subset == "cold_items":
                key = "cold_recall@50"
            for name in names:
                pub.put(f"{track}.{name}.{key}", f"{value:.4f}", [latest])
            if subset == "cold_items" and model == m2.get("candidate", "textknn-finetuned"):
                pub.values[f"run:{track}.m2"] = latest["id"]
        if subset == "all":
            try:
                scores[model] = board.Scores.read(e, runs, "ndcg@20")
            except ValueError:
                continue

    candidate = m1.get("candidate", "pustak-hybrid")
    site = pub.tracks.setdefault(track, {})
    if candidate in scores:
        mean = scores[candidate].frame["ndcg@20"].mean()
        site["hybrid"] = {"ndcg@20": round(mean, 4)}
        pub.values[f"run:{track}.m1"] = _ids(groups[candidate, "all"])

    # Use the M1 allowlist order for ties and the scoreboard's tuning and seed checks.
    options = {}
    for model in m1.get("baselines_by_track", {}).get(track, []):
        runs = groups.get((model, "all"), [])
        if model not in scores or any(r["role"] != "baseline" for r in runs):
            continue
        try:
            board._eligible(e, model, runs)
        except ValueError:
            continue
        options[model] = scores[model].frame["ndcg@20"].mean()
    if not options:
        return
    best = max(options, key=options.get)
    baseline = options[best]
    refs = groups[best, "all"]
    site["baseline"] = {"ndcg@20": round(baseline, 4)}
    for suffix in ("best_baseline", "best_baseline.name"):
        pub.put(f"{track}.{suffix}", best, refs)
    pub.put(f"{track}.best_baseline.ndcg@20", f"{baseline:.4f}", refs)
    for model, score in scores.items():
        try:
            a, b = score.pair(scores[best], "ndcg@20")
        except ValueError:
            continue
        delta, lo, hi = bootstrap_diff(a, b, n=m1.get("bootstrap_resamples", 10_000), seed=0)
        interval = f"{delta:+.4f} [{lo:.4f}, {hi:.4f}]"
        sources = groups[model, "all"] + refs
        pub.put(f"{track}.{model}.delta_ci95", interval, sources)
        if model in MODELS:
            pub.put(f"{track}.{MODELS[model]}.delta_ci95", interval, sources)
        if model == candidate:
            pub.put(f"{track}.gain_ci", interval, sources)
            if baseline > 0:
                pub.put(f"{track}.gain_vs_best_baseline", f"{100 * delta / baseline:.1f}", sources)


def _sliders(pub: Publication, e: board.Evidence) -> None:
    levels = {0: "low", 0.5: "mid", 1: "high"}
    for r in sorted(e.of_kind("slider"), key=lambda r: (r["finished"], r["id"])):
        cfg = r["config"]
        if r["model"] != "pustak-hybrid" or not board._metrics(r):
            continue
        slider = cfg.get("slider")
        if slider not in ("gems", "varied", "variety"):
            continue
        track = r["track"]
        pub.values[f"run:{track}.sliders"] = r["id"]
        level = levels.get(cfg.get("value"))
        if not level:
            continue
        name = "gems" if slider == "gems" else "variety"
        fields = {"ndcg": "ndcg@20", "tail": "long_tail@50", "diversity": "ild@50"}
        for key, metric in fields.items():
            try:
                value = board._number(r["metrics"], metric)
            except ValueError:
                continue
            pub.put(f"{track}.{name}.{level}.{key}", f"{value:.4f}", [r])


def _facts(data: dict, prefix: str = ""):
    for key, value in data.items():
        path = prefix + key
        if isinstance(value, dict):
            yield from _facts(value, path + ".")
        elif isinstance(value, str) and value.strip():
            yield path, value
        elif type(value) in (int, float) and math.isfinite(value):
            yield path, value


def _format(key: str, value: str | float) -> str:
    if isinstance(value, str):
        return value
    if key in {"catalogue.n", "catalogue.south_asian"}:
        return f"{value:,.0f}"
    if key.endswith(("_kb", "_kib", "_mib", "_pct", "minutes")):
        return f"{value:.1f}"
    if key.endswith(("_bytes", "_ms", "files", "year", "books")):
        return f"{value:.0f}"
    return f"{value:.4f}"


def _site(pub: Publication, e: board.Evidence) -> None:
    for model in ("measure", "reference", "check-site"):
        run = e.latest.get(("site", "site", model))
        for key, value in _facts(board._metrics(run)):
            if model == "check-site":
                field_name = key.removeprefix("s5.").removeprefix("budget.")
                names = ["budget." + field_name]
                pub.values["run:site.budget"] = run["id"]
                units = {
                    "max_file_bytes": ("file_mib", 2**20),
                    "max_model_part_bytes": ("part_mib", 2**20),
                    "max_part_bytes": ("part_mib", 2**20),
                    "html_css_js_bytes": ("shell_kib", 1024),
                    "shell_bytes": ("shell_kib", 1024),
                    "font_bytes": ("fonts_kib", 1024),
                    "fonts_bytes": ("fonts_kib", 1024),
                }
                if field_name in units and not isinstance(value, str):
                    alias, scale = units[field_name]
                    pub.put("budget." + alias, f"{value / scale:.1f}", [run])
                alias = {
                    "file_count": "files", "files": "files",
                    "dist_bytes": "total_bytes", "bytes": "total_bytes",
                }.get(field_name)
                if alias:
                    pub.put("budget." + alias, _format(alias, value), [run])
            elif model == "reference":
                names = ["reference." + key.removeprefix("s8.")]
                pub.values["run:reference"] = run["id"]
            else:
                names = ["site." + key]
                # The shell and font weights of the budget come from the S1 browser measurement.
                weights = {"s1.html_css_js_bytes": "shell_kib", "s1.font_bytes": "fonts_kib"}
                if key in weights and not isinstance(value, str):
                    pub.put("budget." + weights[key], f"{value / 1024:.1f}", [run])
                if "." in key:
                    pub.values["run:site." + key.split(".")[0]] = run["id"]
                if key == "s8.first_load_bytes":
                    names.append("site.first_load_bytes")
            for name in names:
                pub.put(name, _format(name, value), [run])
                if name.endswith(".first_load_bytes") and not isinstance(value, str):
                    pub.put(name.removesuffix("bytes") + "kb", f"{value / 1000:.1f}", [run])


def _data(pub: Publication, e: board.Evidence) -> None:
    records = sorted(e.latest.values(), key=lambda r: (r["finished"], r["id"]))
    for r in records:
        if r["role"] != "data" and r["kind"] not in ("data", "catalogue"):
            continue
        for raw, value in _facts(board._metrics(r)):
            if raw.startswith("catalogue."):
                key = raw
            elif raw.startswith(("ratings_sample.", "open.ratings_sample.")):
                if r["track"] != "open" and not raw.startswith("open."):
                    continue
                key = "open." + raw.removeprefix("open.")
            elif r["model"] == "ratings_sample" and r["track"] == "open":
                key = "open.ratings_sample." + raw
            elif "catalogue" in (r["model"], r["kind"]) or raw == "wikidata_coverage_pct":
                key = "catalogue." + raw
            else:
                continue
            pub.put(key, _format(key, value), [r])

    for path in sorted((e.root / "measurements").glob("*_colab/**/*.json"), reverse=True):
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            continue
        timing = data.get("finetune", data)
        if not isinstance(timing, dict) or "quickstart" in str(timing.get("notebook", path.stem)):
            continue
        facts = dict(_facts(timing))
        if "hardware" not in facts and "minutes" not in facts:
            continue
        for key in ("hardware", "minutes"):
            if key in facts:
                pub.put("finetune." + key, _format(key, facts[key]), [])
                if isinstance(timing.get("run_id"), str):
                    pub.values["run:finetune." + key] = timing["run_id"]
        break


def _publication(runs_dir: Path, acceptance: Path) -> tuple[Publication, dict]:
    acceptance = Path(acceptance).resolve()
    config = json.loads(acceptance.read_text(encoding="utf-8"))
    root = acceptance.parent.parent if acceptance.parent.name == "config" else ROOT
    e = board.Evidence.read(root, Path(runs_dir))
    targets = {t["id"]: t for t in config["targets"]}
    pub = Publication()
    for track in config["tracks"]:
        _models(pub, e, track, targets.get("M1", {}), targets.get("M2", {}))
        run = e.latest.get(("bandit", track, "bandit"))
        for policy in ("none", "greedy", "thompson"):
            try:
                value = board._number(board._metrics(run), f"{policy}.hit@10")
            except ValueError:
                continue
            pub.put(f"{track}.m5.{policy}", f"{value:.4f}", [run])
            if policy == "none":
                pub.put(f"{track}.m5.static", f"{value:.4f}", [run])
            pub.values[f"run:{track}.m5"] = run["id"]
    _sliders(pub, e)
    _site(pub, e)
    _data(pub, e)
    links = acceptance.with_name("links.toml")
    if links.is_file():
        with links.open("rb") as stream:
            data = tomllib.load(stream)
        for key, value in data.get("links", data).items():
            if isinstance(value, str) and value.strip():
                pub.values["link:" + key] = value.strip()

    # Read the scoreboard's own verdicts, including deferrals and partial-track failures.
    with TemporaryDirectory() as directory:
        report = Path(directory) / "report.md"
        board.scoreboard(Path(runs_dir), acceptance, False, report)
        lines = report.read_text(encoding="utf-8").splitlines()
    summary = lines[-1]
    pub.values["sb:acceptance.short_status"] = summary
    pub.values["sb:not_met_list"] = summary.removeprefix("NOT MET: ") if ":" in summary else "None"
    findings = [line[2:] for line in lines if re.match(r"^- M5(?: \(|:)", line)]
    if findings:
        pub.values["sb:m5.finding"] = ". ".join(findings)
    site = {
        "generated": max((r["finished"] for r in e.records), default=None),
        "tracks": {track: scores for track, scores in pub.tracks.items() if scores},
    }
    return pub, site


def resolve_tokens(runs_dir=RUNS, acceptance=CONFIG / "acceptance.json") -> dict[str, str]:
    """Return replacements indexed by the full token name, such as sb:open.m5.static."""
    return _publication(Path(runs_dir), Path(acceptance))[0].values


def _template(path: Path) -> tuple[Path, Path]:
    if path.suffix == ".tmpl":
        return path, path.with_suffix("")
    if path.stem.endswith(".tmpl"):
        return path, path.with_name(path.stem[:-5] + path.suffix)
    candidates = [path.with_name(path.name + ".tmpl")]
    if path.suffix:
        candidates.append(path.with_name(path.stem + ".tmpl" + path.suffix))
    existing = [p for p in candidates if p.is_file()]
    if len(existing) > 1:
        raise ValueError(f"ambiguous templates for {path}")
    return (existing or [path])[0], path


def _fill(
    paths: list[Path], values: Mapping[str, str], *, check: bool, allow_missing: bool,
    generated: Mapping[Path, bytes] | None = None,
) -> list[str]:
    outputs = dict(generated or {})
    templates = {}
    missing = set()
    for path in dict.fromkeys(paths):
        src, dest = _template(path)
        if dest in outputs:
            continue
        raw = src.read_bytes()
        template = raw.decode("utf-8")
        keys = set(TOKEN.findall(template))
        missing.update(keys - values.keys())
        outputs[dest] = TOKEN.sub(lambda m: values.get(m[1], m[0]), template).encode("utf-8")
        if keys and src == dest:
            name = dest.stem + ".tmpl.js" if dest.suffix == ".js" else dest.name + ".tmpl"
            templates[dest.with_name(name)] = raw
    problems = [f"unresolved token {{{{{key}}}}}" for key in sorted(missing)]
    if problems and not allow_missing:
        return problems
    for problem in problems:
        print("warning: " + problem, file=sys.stderr)
    stale = []
    for dest, raw in (templates | outputs).items():
        if dest.is_file() and dest.read_bytes() == raw:
            continue
        if check:
            stale.append(f"out of date: {dest}")
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(raw)
    return stale


def fill(paths: list[Path], values: Mapping[str, str], *, check: bool) -> list[str]:
    """Return missing keys or stale paths. Validate all substitutions before writing."""
    return _fill(paths, values, check=check, allow_missing=False)


def cli_numbers(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak numbers", description=__doc__)
    parser.add_argument("--fill", nargs="+", metavar="PATH")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--allow-missing", action="store_true")
    parser.add_argument("--site-json", action="store_true")
    parser.add_argument("--runs", type=Path, default=RUNS)
    parser.add_argument("--acceptance", type=Path, default=CONFIG / "acceptance.json")
    args = parser.parse_args(argv)
    if not (args.fill or args.site_json):
        parser.error("supply --fill or --site-json")
    try:
        pub, site = _publication(args.runs, args.acceptance)
        files = [
            Path(p).resolve() for pattern in args.fill or []
            for p in (sorted(glob.glob(pattern)) or [pattern])
        ]
        generated = {}
        # A baseline without runs is reported as not run, like the scoreboard does.
        values = dict(pub.values)
        for path in files:
            for key in TOKEN.findall(_template(path)[0].read_text(encoding="utf-8")):
                if key not in values and NOT_RUN.fullmatch(key):
                    values[key] = "not run"
        pub.values = values
        if args.site_json:
            parent = args.acceptance.resolve().parent
            root = parent.parent if parent.name == "config" else ROOT
            dest = root / "site/src/data/scoreboard.json"
            generated[dest] = (json.dumps(site, indent=2) + "\n").encode("utf-8")
        problems = _fill(
            files, pub.values, check=args.check, allow_missing=args.allow_missing,
            generated=generated,
        )
    except (OSError, ValueError) as exc:
        problems = [str(exc)]
    for problem in problems:
        print(problem, file=sys.stderr)
    return int(bool(problems))
