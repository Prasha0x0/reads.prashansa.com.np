from __future__ import annotations

import json
from pathlib import Path

import polars as pl
import pytest

from pustak import paths
from pustak.mood import QUANTIZATION
from pustak.runs import start_run
from pustak.scoreboard import check_numbers, cli_scoreboard, scoreboard

ROOT = Path(__file__).resolve().parents[1]
ACCEPTANCE = ROOT / "config/acceptance.json"
FLOOR = ROOT / "tests/fixtures/acceptance-floor.json"
SHA = "a" * 64


def config(root: Path, ids: list[str], tracks: tuple[str, ...] = ("open",)) -> Path:
    data = json.loads(ACCEPTANCE.read_bytes())
    data["tracks"] = list(tracks)
    data["targets"] = [t for t in data["targets"] if t["id"] in ids]
    for target in data["targets"]:
        if "tracks" in target:
            target["tracks"] = list(tracks)
    path = root / "config/acceptance.json"
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")
    budget = path.parent / "tuning/budget.toml"
    budget.parent.mkdir(exist_ok=True)
    budget.write_text("[trials]\nopen = 30\ngoodreads = 20\n", encoding="utf-8")
    path.with_name("splits.json").write_text(
        json.dumps(dict.fromkeys(tracks, SHA)), encoding="utf-8"
    )
    return path


def tune(
    root: Path, model: str, *, track: str = "open", sha: str = SHA, part: str = "val",
    users: str = "val-subsample", done: int | None = None, budget: int | None = None,
    empty: bool = False, params: dict | None = None,
) -> str:
    limit = 30 if track == "open" else 20
    cfg = {
        "trials": limit, "part": part, "users": users, "subsample": 10000,
        "space": {} if empty else {"alpha": {"type": "int", "low": 1, "high": 3}},
        "space_empty": empty,
    }
    role = "candidate" if model in {"pustak-hybrid", "textknn-finetuned"} else "baseline"
    r = start_run("tune", track, model, role, cfg, split_sha256=sha, runs_dir=root / "runs")
    r.log(**{
        "best_ndcg@20": 0.5, "best_params": params if params is not None else {},
        "trials_done": limit if done is None else done,
        "trials_budget": limit if budget is None else budget,
    })
    r.finish()
    return r.id


def evaluation(
    root: Path, model: str, scores: list[float], *, track: str = "open", sha: str = SHA,
    users: list[int] | None = None, seed: int = 0, subset: str = "all",
    params: dict | None = None, tune_run: str | None = None,
) -> None:
    if tune_run is None:
        tune_run = tune(root, model, track=track, sha=sha, params=params)
    cfg = {**(params or {}), "part": "test", "subset": subset, "seed": seed, "tune_run": tune_run}
    role = "candidate" if model in {"pustak-hybrid", "textknn-finetuned"} else "baseline"
    r = start_run("eval", track, model, role, cfg, split_sha256=sha, runs_dir=root / "runs")
    frame = pl.DataFrame({
        "row": list(range(len(scores))),
        "user": users if users is not None else list(range(100, 100 + len(scores))),
        "ndcg@20": scores, "recall@50": scores,
    })
    r.save_table("per_user", frame)
    mean = sum(scores) / len(scores)
    r.log(**{"ndcg@20": mean, "recall@50": mean, "n_users": len(scores)})
    r.finish()


def build(root: Path, cfg: Path) -> tuple[int, str]:
    report = root / "SCOREBOARD.md"
    code = scoreboard(root / "runs", cfg, False, report)
    return code, report.read_text(encoding="utf-8")


def test_missing_run_is_fail(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M3", "S2", "S8"])
    code, report = build(tmp_path, cfg)
    assert code == 1
    assert "- M3 (open): FAIL missing" in report
    assert "- S2: FAIL" in report and "/book/.accessibility missing" in report
    assert "s8.ttfr_ms ours missing" in report


def test_check_exit_code(tmp_path: Path, capsys: pytest.CaptureFixture) -> None:
    cfg = config(tmp_path, ["M5"])
    args = ["--runs", str(tmp_path / "runs"), "--acceptance", str(cfg), "--check"]
    assert cli_scoreboard(args) == 1
    r = start_run("bandit", "open", "bandit", "candidate", {}, runs_dir=tmp_path / "runs")
    r.log(**{"none.hit@10": 0.25, "thompson.hit@10": 0.25})
    r.finish()
    assert cli_scoreboard(args) == 0
    assert capsys.readouterr().out.splitlines()[-1] == "ALL TARGETS MET"


def test_m1_uses_track_baselines(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M1"])
    evaluation(tmp_path, "toppop", [0.1, 0.7])
    evaluation(tmp_path, "sasrec", [1.0, 1.0])
    evaluation(tmp_path, "pustak-hybrid", [0.8, 0.2], users=[101, 100])
    code, report = build(tmp_path, cfg)
    assert code == 0
    assert "- M1 (open): PASS" in report
    assert "toppop 0.4" in report
    evaluation(tmp_path, "itemknn", [0.3, 0.9])
    code, report = build(tmp_path, cfg)
    assert code == 1
    assert "itemknn 0.6" in report


def test_track_tables_include_each_configured_baseline(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M1"], ("open", "goodreads"))
    expected = json.loads(cfg.read_bytes())["targets"][0]["baselines_by_track"]
    evaluation(tmp_path, "toppop", [0.25])
    _, report = build(tmp_path, cfg)
    for track, models in expected.items():
        section = report.split(f"## {track}\n", 1)[1].split("\n## ", 1)[0]
        for model in models:
            rows = [line for line in section.splitlines() if line.startswith(f"| {model} |")]
            assert len(rows) == 1
            cells = [cell.strip() for cell in rows[0].strip("|").split("|")]
            if track == "open" and model == "toppop":
                assert cells[2:4] == ["1", "0.25"]
            else:
                assert cells[2] == ("0 of 3 seeds" if model == "sasrec" else "0")
                assert cells[3:] == ["not run"] * 10
        if "sasrec" not in models:
            assert "| sasrec |" not in section


@pytest.mark.parametrize(
    ("target", "model", "base", "subset"),
    [("M1", "pustak-hybrid", "toppop", "all"),
     ("M2", "textknn-finetuned", "textknn-base", "cold_items")],
)
def test_d1_test_eval_requires_its_winning_tune(
    tmp_path: Path, target: str, model: str, base: str, subset: str,
) -> None:
    cfg = config(tmp_path, [target, "M6"])
    evaluation(tmp_path, base, [0.1], subset=subset)
    rid = tune(tmp_path, model, params={"alpha": 2})
    tune(tmp_path, model, params={"alpha": 3})
    evaluation(tmp_path, model, [0.5], params={"alpha": 2}, tune_run=rid, subset=subset)
    assert build(tmp_path, cfg)[0] == 0
    evaluation(tmp_path, model, [0.5], params={"alpha": 3}, tune_run=rid, subset=subset)
    code, report = build(tmp_path, cfg)
    assert code == 1 and f"- {target} (open): FAIL untuned {model}" in report
    assert "- M6 (open): FAIL" in report and "best_params" in report
    evaluation(tmp_path, base, [0.0], tune_run="absent", subset=subset)
    assert f"- {target} (open): FAIL untuned {base}" in build(tmp_path, cfg)[1]


def test_d2_pairing_uses_user_and_digest(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M2"])
    evaluation(tmp_path, "textknn-base", [0.8, 0.1], subset="cold_items")
    args = {"users": [101, 100], "subset": "cold_items"}
    evaluation(tmp_path, "textknn-finetuned", [0.2, 0.9], **args)
    assert build(tmp_path, cfg)[0] == 0
    evaluation(tmp_path, "textknn-finetuned", [0.2, 0.9], sha="b" * 64, **args)
    assert "- M2 (open): FAIL split sha256 mismatch" in build(tmp_path, cfg)[1]
    evaluation(tmp_path, "textknn-finetuned", [0.2, 0.9], users=[100, 999], subset="cold_items")
    assert "- M2 (open): FAIL unequal paired user sets" in build(tmp_path, cfg)[1]


def test_d3_track_table_reports_paired_interval_and_holm(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M1"])
    evaluation(tmp_path, "toppop", [0.25] * 4)
    evaluation(tmp_path, "itemknn", [0.125, 0.25, 0.25, 0.25])
    evaluation(tmp_path, "pustak-hybrid", [0.5, 0.5, 0.5, 0.25])
    _, report = build(tmp_path, cfg)
    rows = {
        cells[1]: cells for line in report.split("## Beyond accuracy")[0].splitlines()
        if line.startswith("| ") and (cells := [v.strip() for v in line.split("|")])
    }
    assert rows["toppop"][5:8] == ["toppop", "0 [0, 0]", "reference"]
    hybrid = rows["pustak-hybrid"]
    assert hybrid[5:7] == ["toppop", "0.1875 [0.0625, 0.25]"]
    assert float(hybrid[7]) == pytest.approx(4 / 256, abs=0.007)
    assert float(rows["itemknn"][7]) == pytest.approx(2 * (3 / 4) ** 4, abs=0.03)
    assert build(tmp_path, cfg)[1] == report


def test_d4_budget_audits_every_tune_and_empty_space(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M6"])
    rid = tune(tmp_path, "toppop", done=1, empty=True)
    evaluation(tmp_path, "toppop", [0.2], tune_run=rid)
    assert build(tmp_path, cfg)[0] == 0
    tune(tmp_path, "itemknn", done=5)
    tune(tmp_path, "itemknn", done=30, budget=5)
    tune(tmp_path, "itemknn")
    code, report = build(tmp_path, cfg)
    assert code == 1 and "- M6 (open): FAIL" in report
    assert "trials_done 5, trials_budget 30" in report
    assert "trials_done 30, trials_budget 30, required 5" not in report
    assert "trials_done 30, trials_budget 5" in report


@pytest.mark.parametrize(("flag", "display", "status"), [(True, "true", "PASS"),
                                                        (None, "missing", "FAIL")])
def test_tuning_table_uses_recorded_empty_space(
    tmp_path: Path, flag: bool | None, display: str, status: str,
) -> None:
    cfg = config(tmp_path, ["M6"])
    run = start_run("tune", "open", "baseline-model", "baseline", {}, runs_dir=tmp_path / "runs")
    metrics = {"trials_done": 1, "trials_budget": 30}
    if flag is not None:
        metrics["space_empty"] = flag
    run.log(**metrics)
    run.finish()
    _, report = build(tmp_path, cfg)
    assert f"| open | baseline-model | 1 | 30 | 30 | {display} | missing | {status} |" in report


@pytest.mark.parametrize(("part", "users"), [("val", "test"), ("test", "val-subsample")])
def test_d5_tune_records_must_name_validation_users(
    tmp_path: Path, part: str, users: str,
) -> None:
    cfg = config(tmp_path, ["M6"])
    evaluation(tmp_path, "toppop", [0.2])
    assert build(tmp_path, cfg)[0] == 0
    tune(tmp_path, "toppop", part=part, users=users)
    tune(tmp_path, "toppop")
    code, report = build(tmp_path, cfg)
    assert code == 1 and "- M6 (open): FAIL" in report
    assert f"part {part}, users {users}" in report


def test_d6_sasrec_averages_distinct_seeds_per_user(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M1"], ("goodreads",))
    evaluation(tmp_path, "pustak-hybrid", [0.2, 0.8], track="goodreads")
    rid = tune(tmp_path, "sasrec", track="goodreads")
    args = {"track": "goodreads", "tune_run": rid}
    evaluation(tmp_path, "sasrec", [1.0, 1.0], seed=1, **args)
    evaluation(tmp_path, "sasrec", [0.0, 0.5], seed=1, **args)
    evaluation(tmp_path, "sasrec", [1.0, 0.25], users=[101, 100], seed=2, **args)
    assert "- M1 (goodreads): FAIL sasrec needs 3 seeds, found 2" in build(tmp_path, cfg)[1]
    evaluation(tmp_path, "sasrec", [0.125, 0.75], seed=3, **args)
    code, report = build(tmp_path, cfg)
    assert code == 0
    assert "| sasrec | baseline | 3 | 0.4375 |" in report
    assert "sasrec 0.4375" in report


MOOD_CONFIG = {"vectors": "mood", "pca_dims": 128, "quantization": QUANTIZATION,
               "vector_sha256": SHA}


def mood_export(root: Path, model: str) -> None:
    mood = {k: v for k, v in MOOD_CONFIG.items() if k != "vectors"}
    cfg = {"versions": ["open", "goodreads"], "mood": {**mood, "variant": model}}
    run = start_run("export", "all", "export-site", "measure", cfg, runs_dir=root / "runs")
    run.finish()


def test_d7_queries_require_shipped_default_encoder_and_all_sets(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M4"])
    target = json.loads(cfg.read_bytes())["targets"][0]
    mood_export(tmp_path, "encoder")

    def query(
        name: str, *, shipped: bool = True, track: str = "open", recall: float | None = 0.0,
        model: str = "encoder",
    ) -> None:
        settings = {**MOOD_CONFIG, "queries": name, "shipped": shipped, "track": track}
        r = start_run("query", track, model, "candidate", settings, runs_dir=tmp_path / "runs")
        if recall is not None:
            r.log(**{"recall@50": recall, "teacher_recall@50": 1.0})
        r.finish()

    query("subject-en", shipped=False, recall=1.0)
    query("subject-en", track="goodreads", recall=1.0)
    assert "missing unique shipped encoder" in build(tmp_path, cfg)[1]
    query("subject-en", recall=0.90)
    for name in target["report_only"]:
        query(name)
    query("subject-en", track="goodreads", recall=0.0)
    assert build(tmp_path, cfg)[0] == 0
    query("handwritten-hi", recall=None)
    query("handwritten-hi", model="other")
    assert "handwritten-hi missing recall@50" in build(tmp_path, cfg)[1]
    query("handwritten-hi")
    query("subject-ne", shipped=False)
    assert "subject-ne missing recall@50" in build(tmp_path, cfg)[1]
    query("subject-ne")
    query("subject-en", recall=0.89)
    assert build(tmp_path, cfg)[0] == 1


def test_queries_require_the_exported_configuration_for_each_set(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M4"])
    target = json.loads(cfg.read_bytes())["targets"][0]

    def query(name: str, recall: float, model: str = "q1-40k", **overrides) -> None:
        settings = {**MOOD_CONFIG, "queries": name, "shipped": True, "track": "open", **overrides}
        r = start_run("query", "open", model, "candidate", settings, runs_dir=tmp_path / "runs")
        r.log(**{"recall@50": recall, "teacher_recall@50": 1.0})
        r.finish()

    for name in [target["queries"], *target["report_only"]]:
        query(name, 1, vectors="finetuned")
    assert "missing exported mood configuration" in build(tmp_path, cfg)[1]
    mood_export(tmp_path, "q1-40k")
    assert build(tmp_path, cfg)[0] == 1
    query(target["queries"], 0.95)
    for name in target["report_only"]:
        query(name, 1, pca_dims=32)
    assert build(tmp_path, cfg)[0] == 1
    for name in target["report_only"]:
        query(name, 0)
    query(target["queries"], 0, pca_dims=32)
    query(target["queries"], 0, quantization=None)
    query(target["queries"], 0, vector_sha256="b" * 64)
    query(target["queries"], 0, model="q2")
    assert build(tmp_path, cfg)[0] == 0
    query(target["queries"], 0.5)
    code, report = build(tmp_path, cfg)
    assert code == 1 and "open q1-40k 0.5 / 1 = 0.5" in report


def test_incomplete_query_runs_keep_their_ids(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M4"])
    target = json.loads(cfg.read_bytes())["targets"][0]
    mood_export(tmp_path, "encoder")
    for name in [target["queries"], *target["report_only"]]:
        settings = {**MOOD_CONFIG, "track": "open", "queries": name, "shipped": True}
        run = start_run("query", "open", "encoder", "candidate", settings,
                        runs_dir=tmp_path / "runs")
        run.log(**{"recall@50": 1.0, "teacher_recall@50": 1.0})
        run.finish()

    records = []
    for settings, fields in [
        ({"track": "open"}, "queries"),
        ({"queries": "subject-en"}, "track"),
        ({"queries": "subject-en"}, "track"),
        ({"track": " "}, "track, queries"),
    ]:
        run = start_run("query", "open", "encoder", "candidate", {**settings, "shipped": True},
                        runs_dir=tmp_path / "runs")
        run.log(**{"recall@50": 0.125})
        run.finish()
        records.append((run.id, fields))

    code, report = build(tmp_path, cfg)
    assert code == 0
    comparison, incomplete = report.split("## Queries\n", 1)[1].split("## Incomplete query records")
    assert "| open | encoder | subject-en | true | 1 |" in comparison
    assert "0.125" not in comparison
    for rid, fields in records:
        assert f"| {rid} | encoder | {fields} |" in incomplete


def test_m6_reads_splits_json(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M6"])
    registry = cfg.with_name("splits.json")
    evaluation(tmp_path, "toppop", [0.2])
    registry.write_text(json.dumps({"open": "b" * 64}), encoding="utf-8")
    assert build(tmp_path, cfg)[0] == 1
    registry.write_text(json.dumps({"open": SHA}), encoding="utf-8")
    assert build(tmp_path, cfg)[0] == 0


def test_targets_never_loosened() -> None:
    floor = json.loads(FLOOR.read_bytes())
    current = json.loads(ACCEPTANCE.read_bytes())
    targets = {t["id"]: t for t in current["targets"]}
    assert len(targets) == len(current["targets"])
    assert set(floor["tracks"]) <= set(current["tracks"])

    def verify(base: dict, actual: dict, direction: str = "") -> None:
        for key, value in base.items():
            assert key in actual, key
            op = key.split("_")[0] if key.split("_")[0] in {"min", "max"} else direction
            new = actual[key]
            if isinstance(value, dict):
                verify(value, new, op)
            elif isinstance(value, (int, float)) and op:
                assert type(new) in (int, float)
                assert new >= value if op == "min" else new <= value
            elif key == "allowed_third_party_hosts":
                assert set(new) <= set(value)
            elif key in {"tracks", "pages", "files", "forbid_in_wrangler_config", "forbid_tracked"}:
                assert set(value) <= set(new)
            elif key not in {"about", "profile", "level", "optional_baselines"}:
                assert new == value, key

    for target in floor["targets"]:
        verify(target, targets[target["id"]])


def test_last_line_format(tmp_path: Path) -> None:
    cfg = config(tmp_path, ["M5", "R1"], ("open", "goodreads"))
    r = start_run("bandit", "open", "bandit", "candidate", {}, runs_dir=tmp_path / "runs")
    r.log(**{"none.hit@10": 0.2, "thompson.hit@10": 0.3})
    r.finish()
    _, report = build(tmp_path, cfg)
    assert report.splitlines()[0] == "<!-- Generated by pustak scoreboard. Do not edit. -->"
    assert report.splitlines()[-1] == "NOT MET: M5(goodreads), R1"
    cfg.with_name("deferred.json").write_text(
        json.dumps({"M5": "Await the second track.", "R1": "Await the notebook."}), encoding="utf-8"
    )
    code, report = build(tmp_path, cfg)
    assert code == 0
    assert "- M5 (goodreads): DEFERRED" in report
    assert report.splitlines()[-1] == "ALL TARGETS MET"


def test_numbers_round_to_claim_precision(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(paths, "ROOT", tmp_path)
    monkeypatch.setattr(paths, "RUNS", tmp_path / "runs")
    evaluation(tmp_path, "itemknn", [0.12346])
    doc = tmp_path / "result.md"
    doc.write_text("NDCG@20 was 0.1235.\nRecall@50: 0.12349\n", encoding="utf-8")
    problems = check_numbers([doc, tmp_path / "absent.md"])
    assert len(problems) == 1 and "0.12349" in problems[0]
