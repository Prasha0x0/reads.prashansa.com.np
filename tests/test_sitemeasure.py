from __future__ import annotations

import json
from pathlib import Path

import pytest

from pustak import runs, scoreboard, sitemeasure


@pytest.mark.parametrize(
    ("warm", "cold", "ref_time", "ref_bytes", "ref_override", "s3a", "s8"),
    [
        (2000, 15000, 15001, 101, {}, True, True),
        (2001, 15000, 15001, 101, {}, False, True),
        (2000, 15001, 15002, 101, {}, False, True),
        (2000, 15000, 15000, 101, {}, True, False),
        (2000, 15000, 15001, 100, {}, True, False),
        (2000, 15000, 15001, 101, {"host": "second-machine"}, True, False),
        (2000, 15000, 15001, 101, {"script": "different.mjs"}, True, False),
        (2000, 15000, 15001, 101, {"measured_at": "2026-12-17T00:00:00Z"}, True, False),
    ],
)
def test_site_decisions(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    warm: int,
    cold: int,
    ref_time: int,
    ref_bytes: int,
    ref_override: dict,
    s3a: bool,
    s8: bool,
) -> None:
    monkeypatch.setattr(runs, "_git", lambda *args: None)
    directory = tmp_path / "runs"
    common = {
        "profile": {"cpu_throttling_rate": 4},
        "runs": 1,
        "script": "site/tests/measure.mjs",
        "host": "first-machine",
        "measured_at": "2026-12-17T00:15:00+01:00",
    }
    ours = {
        "s3a.warm_ms": warm,
        "s3a.cold_ms": cold,
        "s8.ttfr_ms": cold,
        "s8.first_load_bytes": 100,
        "s6.third_party_hosts": [],
        "s7.offline_ok": True,
    }
    theirs = {"s8.ttfr_ms": ref_time, "s8.first_load_bytes": ref_bytes}
    for reference, metrics in ((False, ours), (True, theirs)):
        payload = {
            **common,
            "url": f"https://{'reference' if reference else 'site'}.invalid",
            "reference": reference,
            "metrics": metrics,
            "samples": {key: [value] for key, value in metrics.items()},
        }
        if reference:
            payload.update(ref_override)
        file = tmp_path / "measurement.json"
        file.write_text(json.dumps(payload), encoding="utf-8")
        assert sitemeasure.cli_site_measure_import([str(file), "--runs", str(directory)]) == 0

    evidence = scoreboard.Evidence.read(tmp_path, directory)
    record = evidence.latest["site", "site", "measure"]
    assert record["role"] == "measure"
    assert record["metrics"] == ours
    assert record["config"] == {
        "url": "https://site.invalid",
        "script": common["script"],
        "host": common["host"],
        "profile": common["profile"],
        "runs": 1,
        "day": "2026-12-16",
    }
    assert evidence.latest["site", "site", "reference"]["metrics"] == theirs
    acceptance = Path(__file__).resolve().parents[1] / "config/acceptance.json"
    targets = {t["id"]: t for t in json.loads(acceptance.read_text(encoding="utf-8"))["targets"]}
    for target, expected in (("S3a", s3a), ("S8", s8)):
        passed, detail = scoreboard._site(evidence, targets[target])
        assert passed is expected, detail
