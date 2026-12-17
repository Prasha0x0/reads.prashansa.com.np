from __future__ import annotations

import json

import polars as pl
import pytest

from pustak import numbers, runs


@pytest.fixture
def evidence(tmp_path, monkeypatch):
    monkeypatch.setattr(runs, "_git", lambda *args: None)
    directory = tmp_path / "measurements/runs"
    config = tmp_path / "config"
    config.mkdir()
    acceptance = config / "acceptance.json"
    acceptance.write_text(json.dumps({
        "tracks": ["open"],
        "targets": [
            {
                "id": "M1", "kind": "model_vs_best_baseline", "part": "test",
                "metric": "ndcg@20", "candidate": "pustak-hybrid", "tracks": ["open"],
                "baselines_by_track": {"open": ["toppop", "ials"]},
                "bootstrap_resamples": 32,
            },
            {"id": "M5", "kind": "bandit", "tracks": ["open"], "steps": 10},
            {"id": "R2", "kind": "evidence", "evidence_glob": "absent/*"},
        ],
    }), encoding="utf-8")
    (config / "links.toml").write_text('[links]\nhf-model="model-page"\nlive-site=""\n',
                                      encoding="utf-8")

    def record(kind, track, model, role, cfg, metrics, users=None):
        run = runs.start_run(kind, track, model, role, cfg, split_sha256="split",
                             runs_dir=directory)
        run.log(**metrics)
        if users is not None:
            run.save_table("per_user", pl.DataFrame({"user": [8, 3], "ndcg@20": users}))
        run.finish()
        return run.id

    model_ids = {}
    for model, score in (("toppop", 0.125), ("ials", 0.25), ("pustak-hybrid", 0.375)):
        role = "candidate" if model == "pustak-hybrid" else "baseline"
        tune = record("tune", "open", model, role, {}, {"best_params": {}})
        metrics = dict.fromkeys(numbers.ACCURACY, score)
        cfg = {"seed": 0, "part": "test", "tune_run": tune}
        model_ids[model] = record("eval", "open", model, role, cfg, metrics, [score, score])
        record("eval", "open", model, role, cfg | {"part": "val"}, {"ndcg@20": 1})
    for model in ("textknn-base", "textknn-finetuned"):
        cfg = {"seed": 0, "part": "test", "subset": "cold_items"}
        rid = record("eval", "open", model, "candidate", cfg, {"recall@50": 0.15})
        model_ids[model] = rid
    for slider in ("gems", "varied"):
        for level in (0, 0.5, 1):
            record("slider", "open", "pustak-hybrid", "measure",
                   {"slider": slider, "value": level},
                   {"ndcg@20": 0.24, "ild@50": level, "long_tail@50": level})
    model_ids["bandit"] = record("bandit", "open", "bandit", "measure", {}, {
        "thompson.hit@10": 0.25, "none.hit@10": 0.125, "greedy.hit@10": 0.2,
    })
    for model in ("measure", "reference"):
        model_ids[model] = record("site", "site", model, "measure", {}, {
            "s8.ttfr_ms": 312.6, "s3a.cold_ms": 29, "s8.first_load_bytes": 12500,
        })
    model_ids["budget"] = record("site", "site", "check-site", "measure", {}, {
        "s5.max_file_bytes": 2**21, "s5.fonts_bytes": 1536, "s5.shell_bytes": 512,
        "s5.file_count": 12, "s5.total_bytes": 123456, "s5.max_model_part_bytes": 2**20,
    })
    record("data", "open", "catalogue", "data", {}, {
        "wikidata_coverage_pct": 54.32, "ratings_sample": {"books": 218, "year": 2017},
    })
    colab = tmp_path / "measurements/test_colab"
    colab.mkdir()
    (colab / "timing.json").write_text('{"hardware":"T4","minutes":31.2}', encoding="utf-8")
    return directory, acceptance, model_ids


def test_sources_and_formats(evidence):
    directory, acceptance, ids = evidence
    values = numbers.resolve_tokens(directory, acceptance)
    expected = {
        "open.best_baseline": "ials", "open.best_baseline.name": "ials",
        "open.best_baseline.ndcg@20": "0.2500", "open.gain_vs_best_baseline": "50.0",
        "open.gain_ci": "+0.1250 [0.1250, 0.1250]",
        "open.pustak-hybrid.delta_ci95": "+0.1250 [0.1250, 0.1250]",
        "open.base.cold_recall@50": "0.1500", "open.finetuned.cold_recall@50": "0.1500",
        "open.m5.static": "0.1250", "open.m5.thompson": "0.2500", "open.m5.greedy": "0.2000",
        "site.s8.first_load_kb": "12.5", "site.s3a.cold_ms": "29",
        "site.first_load_bytes": "12500", "reference.ttfr_ms": "313",
        "reference.first_load_bytes": "12500", "reference.first_load_kb": "12.5",
        "open.gems.mid.ndcg": "0.2400", "open.gems.high.tail": "1.0000",
        "open.variety.low.diversity": "0.0000", "open.ratings_sample.books": "218",
        "open.ratings_sample.year": "2017", "catalogue.wikidata_coverage_pct": "54.3",
        "finetune.hardware": "T4", "finetune.minutes": "31.2",
        "budget.file_mib": "2.0", "budget.part_mib": "1.0", "budget.fonts_kib": "1.5",
        "budget.shell_kib": "0.5", "budget.files": "12", "budget.total_bytes": "123456",
        "acceptance.short_status": "NOT MET: R2", "not_met_list": "R2",
    }
    for metric in numbers.ACCURACY:
        key = "long_tail_share" if metric == "long_tail@50" else metric
        expected[f"open.ials.{key}"] = "0.2500"
    for key, value in expected.items():
        assert values["sb:" + key] == value
    for key, model in {
        "open.m1": "pustak-hybrid", "open.m2": "textknn-finetuned", "open.m5": "bandit",
        "open.ials.ndcg@20": "ials", "site.s3a": "measure", "site.s8": "measure",
        "site.budget": "budget", "reference": "reference",
    }.items():
        assert values["run:" + key] == ids[model]
    assert (directory / values["run:open.sliders"] / "run.json").is_file()
    assert "PASS" in values["sb:m5.finding"]
    assert values["link:hf-model"] == "model-page"
    assert "link:live-site" not in values


def test_fill_templates_and_check(tmp_path):
    readme = tmp_path / "README.md"
    raw = b"result {{sb:open.x}}\r\n"
    readme.write_bytes(raw)
    template = tmp_path / "explainer.tmpl.js"
    template.write_bytes(b"'{{run:open.x}}'")
    script = tmp_path / "explainer.js"
    values = {"sb:open.x": "0.1234", "run:open.x": "eval-x"}
    assert numbers.fill([readme, script, template], values, check=False) == []
    assert readme.read_bytes() == b"result 0.1234\r\n"
    assert readme.with_suffix(".md.tmpl").read_bytes() == raw
    assert template.read_bytes() == b"'{{run:open.x}}'"
    assert script.read_bytes() == b"'eval-x'"
    assert numbers.fill([readme, script], values, check=True) == []
    values["run:open.x"] = "later"
    assert numbers.fill([script], values, check=True) == [f"out of date: {script}"]
    assert script.read_bytes() == b"'eval-x'"


def test_missing_and_site_json(evidence, tmp_path, capsys):
    directory, acceptance, _ = evidence
    opts = ["--runs", str(directory), "--acceptance", str(acceptance)]
    template = tmp_path / "page.md.tmpl"
    template.write_text("{{link:live-site}} {{sb:absent}} {{sb:budget.files}}", encoding="utf-8")
    dest = tmp_path / "page.md"
    cmd = opts + ["--fill", str(dest)]
    assert numbers.cli_numbers(cmd) == 1
    errors = capsys.readouterr().err
    assert "{{link:live-site}}" in errors and "{{sb:absent}}" in errors
    assert not dest.exists()
    assert numbers.cli_numbers(cmd + ["--allow-missing", "--site-json"]) == 0
    assert "warning:" in capsys.readouterr().err
    assert dest.read_text(encoding="utf-8") == "{{link:live-site}} {{sb:absent}} 12"
    site = tmp_path / "site/src/data/scoreboard.json"
    track = json.loads(site.read_bytes())["tracks"]["open"]
    assert track == {"hybrid": {"ndcg@20": 0.375}, "baseline": {"ndcg@20": 0.25}}
    assert numbers.cli_numbers(opts + ["--site-json", "--check"]) == 0


def test_untuned_high_score_cannot_win(evidence):
    directory, acceptance, ids = evidence
    path = directory / ids["ials"] / "run.json"
    record = json.loads(path.read_bytes())
    record["config"]["tune_run"] = "absent"
    path.write_text(json.dumps(record), encoding="utf-8")
    values = numbers.resolve_tokens(directory, acceptance)
    assert values["sb:open.best_baseline"] == "toppop"
    assert "M1" in values["sb:not_met_list"]
