"""Draw publication charts from the same finished runs used by the scoreboard."""

from __future__ import annotations

import argparse
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np

from pustak import scoreboard as board
from pustak.metrics import bootstrap_diff
from pustak.paths import ROOT, RUNS


def _style(path: Path) -> str:
    css = path.read_text(encoding="utf-8")
    colors = re.findall(
        r"--([\w-]+):\s*light-dark\(\s*(#[\da-fA-F]+)\s*,\s*(#[\da-fA-F]+)\s*\)", css,
    )
    required = {"ink", "paper", "accent", "edge", "line"}
    if required - {name for name, _, _ in colors}:
        raise ValueError(f"missing chart colors in {path}")
    light = "".join(f"--{name}:{day};" for name, day, _ in colors)
    dark = "".join(f"--{name}:{night};" for name, _, night in colors)
    return (
        f":root{{{light}}}@media (prefers-color-scheme: dark){{:root{{{dark}}}}}"
        "svg{background:var(--paper)}text{font:14px Manrope,system-ui,sans-serif;fill:var(--ink)}"
        ".heading{font-size:18px;font-weight:700}.axis{stroke:var(--edge)}"
        ".series,.whisker{stroke:var(--accent);stroke-width:2;fill:none}"
        ".whisker{stroke:var(--ink)}.dot,.hybrid{fill:var(--accent)}.bar{fill:var(--edge)}"
    )


def _node(parent: ET.Element, tag: str, **attrs) -> ET.Element:
    return ET.SubElement(parent, tag, {k: str(v) for k, v in attrs.items()})


def _text(svg: ET.Element, x: float, y: float, text: str, **attrs) -> None:
    _node(svg, "text", x=x, y=y, **attrs).text = text


def _canvas(title: str, desc: str, height: int, style: str) -> ET.Element:
    svg = ET.Element("svg", {
        "xmlns": "http://www.w3.org/2000/svg", "viewBox": f"0 0 780 {height}",
        "role": "img", "aria-labelledby": "title desc",
    })
    _node(svg, "title", id="title").text = title
    _node(svg, "desc", id="desc").text = desc
    _node(svg, "style").text = style
    _text(svg, 20, 30, title, **{"class": "heading"})
    return svg


def _line(svg: ET.Element, x: float, y: float, xx: float, yy: float, cls: str) -> None:
    _node(svg, "line", x1=x, y1=y, x2=xx, y2=yy, **{"class": cls})


def _scale(value: float, domain: list[float], start: int, end: int) -> float:
    low, high = min(domain), max(domain)
    fraction = (value - low) / (high - low) if high > low else 0.5
    return start + fraction * (end - start)


def _slider(e: board.Evidence, track: str, name: str, style: str) -> ET.Element:
    metric, xlabel = (
        ("long_tail@50", "Long-tail share") if name == "gems" else ("ild@50", "ILD")
    )
    svg = _canvas(
        f"{track} / {name}", f"NDCG@20 by {xlabel}. Labels give the slider setting.",
        320, style,
    )
    points = {}
    for r in sorted(e.of_kind("slider"), key=lambda r: (r["finished"], r["id"])):
        slider = r["config"].get("slider")
        if r["track"] != track or r["model"] != "pustak-hybrid":
            continue
        if ("varied" if slider == "variety" else slider) != name:
            continue
        level = r["config"].get("value")
        if level not in (0, 0.25, 0.5, 0.75, 1):
            continue
        metrics = board._metrics(r)
        if not metrics:
            continue
        points[level] = board._number(metrics, metric), board._number(metrics, "ndcg@20")
    if not points:
        _text(svg, 20, 74, "No slider measurements")
        return svg
    xs, ys = map(list, zip(*points.values(), strict=True))
    _line(svg, 80, 75, 80, 252, "axis")
    _line(svg, 80, 252, 712, 252, "axis")
    _text(svg, 20, 58, "NDCG@20")
    _text(svg, 360, 302, xlabel)
    # Inset point positions leave room for the setting labels at the extremes.
    for values, start, end, horizontal in [(xs, 108, 682, True), (ys, 225, 85, False)]:
        for v in sorted({min(values), max(values)}):
            pos = _scale(v, values, start, end)
            if horizontal:
                _text(svg, pos, 272, f"{v:.4f}", **{"text-anchor": "middle"})
            else:
                _text(svg, 70, pos + 4, f"{v:.4f}", **{"text-anchor": "end"})
    coords = [
        (level, _scale(x, xs, 108, 682), _scale(y, ys, 225, 85))
        for level, (x, y) in sorted(points.items())
    ]
    _node(svg, "polyline", points=" ".join(f"{x},{y}" for _, x, y in coords),
          **{"class": "series"})
    for level, x, y in coords:
        dot = _node(svg, "circle", cx=x, cy=y, r=4, **{"class": "dot"})
        vx, vy = points[level]
        _node(dot, "title").text = f"{level:g}: {xlabel} {vx:.4f}, NDCG@20 {vy:.4f}"
        _text(svg, x + 6, y - 7, f"{level:g}")
    return svg


def _results(e: board.Evidence, track: str, style: str) -> ET.Element:
    rows = []
    for (model, subset), runs in e.eval_groups(track, "test").items():
        if subset != "all" or all("error" in r for r in runs):
            continue
        scores = board.Scores.read(e, runs, "ndcg@20").frame["ndcg@20"].to_numpy()
        mean, low, high = bootstrap_diff(scores, np.zeros_like(scores), seed=0)
        rows.append((model, mean, low, high))
    svg = _canvas(
        f"{track} / Test NDCG@20",
        "Bars show mean NDCG@20. Whiskers show the 95% bootstrap interval over users.",
        max(100, 68 + len(rows) * 36), style,
    )
    if not rows:
        _text(svg, 20, 74, "No test measurements")
        return svg
    maximum = max(row[3] for row in rows) or 1
    for i, (model, mean, low, high) in enumerate(sorted(rows, key=lambda row: -row[1])):
        y = 65 + 36 * i
        _text(svg, 20, y + 4, model)
        cls = "hybrid" if model == "pustak-hybrid" else "bar"
        scale = 345 / maximum
        _node(svg, "rect", x=176, y=y - 7, width=mean * scale, height=14, **{"class": cls})
        left, right = 176 + low * scale, 176 + high * scale
        _line(svg, left, y, right, y, "whisker")
        for edge in (left, right):
            _line(svg, edge, y - 9, edge, y + 9, "whisker")
        _text(svg, 550, y + 4, f"{mean:.4f}  [{low:.4f}, {high:.4f}]")
    return svg


def _bandit(e: board.Evidence, tracks: list[str], style: str) -> ET.Element:
    svg = _canvas(
        "Session feedback", "Each column shows the hit rate at the named step for each policy.",
        104 + len(tracks) * 148, style,
    )
    steps = (5, 10, 20)
    columns = (172, 373, 574)
    for x, step in zip(columns, steps, strict=True):
        _text(svg, x, 64, f"Step {step}")
    for i, track in enumerate(tracks):
        top = 92 + i * 148
        _text(svg, 20, top, track, **{"class": "heading"})
        run = e.latest.get(("bandit", track, "bandit"))
        metrics = board._metrics(run)
        if not metrics:
            _text(svg, 20, top + 30, "No session measurements")
            continue
        for j, policy in enumerate(("none", "greedy", "thompson")):
            y = top + 28 + 32 * j
            _text(svg, 20, y, policy)
            for x, step in zip(columns, steps, strict=True):
                value = board._number(metrics, f"{policy}.hit@{step}")
                _node(svg, "rect", x=x, y=y - 9, width=108 * value, height=9,
                      **{"class": "bar"})
                _text(svg, x + 116, y, f"{value:.4f}")
    return svg


def charts(
    runs_dir: Path = RUNS, output: Path = ROOT / "assets",
    tokens: Path = ROOT / "site/src/styles/tokens.css",
) -> None:
    style = _style(tokens)
    evidence = board.Evidence.read(ROOT, runs_dir)
    tracks = ["open", "goodreads"]
    figures = {"chart-bandit": _bandit(evidence, tracks, style)}
    for track in tracks:
        for name in ("gems", "varied"):
            figures[f"chart-{name}-{track}"] = _slider(evidence, track, name, style)
        figures[f"chart-results-{track}"] = _results(evidence, track, style)
    output.mkdir(parents=True, exist_ok=True)
    for name, svg in figures.items():
        ET.indent(svg)
        (output / f"{name}.svg").write_bytes(ET.tostring(svg, encoding="utf-8") + b"\n")


def cli_charts(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak charts")
    parser.add_argument("--runs", type=Path, default=RUNS)
    parser.add_argument("--output", type=Path, default=ROOT / "assets")
    parser.add_argument("--tokens", type=Path, default=ROOT / "site/src/styles/tokens.css")
    args = parser.parse_args(argv)
    try:
        charts(args.runs, args.output, args.tokens)
    except (OSError, ValueError) as exc:
        print(exc, file=sys.stderr)
        return 1
    return 0
