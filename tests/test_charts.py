from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from pathlib import Path

import polars as pl

from pustak import charts, runs

NS = {"s": "http://www.w3.org/2000/svg"}
NUMBER = re.compile(r"(?<![\w.])\d+(?:\.\d+)?(?![\w.])")


def test_charts_show_recorded_values(tmp_path, monkeypatch):
    monkeypatch.setattr(runs, "_git", lambda *args: None)
    directory = tmp_path / "runs"
    output = tmp_path / "assets"
    expected = {}
    for i, track in enumerate(("open", "goodreads")):
        for slider, metric in (("gems", "long_tail@50"), ("varied", "ild@50")):
            # Cutoffs in the axis labels also occur in the metric keys.
            allowed = {20.0}
            for j, level in enumerate((0, 0.25, 0.5, 0.75, 1)):
                score = (18 + i + j) / 100
                x = (7 + 2 * j) / 32
                with runs.start_run(
                    "slider", track, "pustak-hybrid", "measure", {"value": level, "slider": slider},
                    runs_dir=directory,
                ) as run:
                    run.log(**{"ndcg@20": score, metric: x})
                allowed.update((level, score, float(f"{x:.4f}")))
            expected[f"chart-{slider}-{track}"] = allowed
        allowed = {20.0}
        for model, score in (("ials", 0.1875), ("pustak-hybrid", 0.3125)):
            with runs.start_run(
                "eval", track, model, "candidate" if model == "pustak-hybrid" else "baseline",
                {"part": "test", "seed": 7}, runs_dir=directory, split_sha256="frozen",
            ) as run:
                run.log(**{"ndcg@20": score})
                run.save_table("per_user", pl.DataFrame({"user": [1, 2], "ndcg@20": [score]*2}))
            allowed.add(score)
        expected[f"chart-results-{track}"] = allowed
        hits = {
            f"{policy}.hit@{step}": (step + 2 * j + i) / 100
            for j, policy in enumerate(("none", "greedy", "thompson")) for step in (5, 10, 20)
        }
        with runs.start_run("bandit", track, "bandit", "measure", {}, runs_dir=directory) as run:
            run.log(**hits)
        expected.setdefault("chart-bandit", {5.0, 10.0, 20.0}).update(hits.values())

    tokens = Path(__file__).resolve().parents[1] / "site/src/styles/tokens.css"
    args = ["--runs", str(directory), "--output", str(output), "--tokens", str(tokens)]
    assert charts.cli_charts(args) == 0
    files = sorted(output.glob("*.svg"))
    assert {p.stem for p in files} == set(expected)
    first_build = [p.read_bytes() for p in files]
    assert charts.cli_charts(args) == 0
    assert first_build == [p.read_bytes() for p in files]

    for path in files:
        svg = ET.parse(path).getroot()
        assert svg.tag == f"{{{NS['s']}}}svg"
        assert "viewBox" in svg.attrib and "width" not in svg.attrib
        assert svg.findtext("s:title", namespaces=NS)
        assert svg.findtext("s:desc", namespaces=NS)
        style = svg.findtext("s:style", namespaces=NS)
        assert "@media (prefers-color-scheme: dark)" in style
        assert "Manrope" in style and "#225e47" in style and "#a9dfbf" in style
        labels = [node.text for node in svg.findall(".//s:text", NS)]
        observed = {float(v) for label in labels for v in NUMBER.findall(label)}
        assert observed <= expected[path.stem]
        if "results" in path.stem:
            assert observed == expected[path.stem]
            assert len(svg.findall("s:rect[@class='hybrid']", NS)) == 1
            assert len(svg.findall("s:line[@class='whisker']", NS)) == 6
        elif "bandit" in path.stem:
            assert observed == expected[path.stem]
            assert len(svg.findall("s:rect", NS)) == 18
        else:
            assert {"0", "0.25", "0.5", "0.75", "1"} <= set(labels)
            assert len(svg.findall("s:circle", NS)) == 5
            assert len(svg.find("s:polyline", NS).get("points").split()) == 5
