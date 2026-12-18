"""Refresh both passes of the Python golden rankings from the committed site fixture inputs."""

from __future__ import annotations

import json
import subprocess
from dataclasses import asdict, fields, replace
from pathlib import Path

import numpy as np
from scipy.sparse import csr_matrix

from pustak.fusion import (
    FusionWeights,
    explain,
    fused_scores,
    item_directions,
    mmr,
    profile_from_row,
)

HERE = Path(__file__).resolve().parent
SHELVES = {"read": 4, "current": 3, "to_read": 2, "dnf": -1}


def refreshed(version: str, path: Path) -> str:
    raw = subprocess.check_output(
        ["node", "--experimental-strip-types", str(HERE / "read-parity-inputs.ts"), version],
        encoding="utf-8",
    )
    inputs = json.loads(raw)
    cases = json.loads(path.read_text(encoding="utf-8"))
    pop = np.asarray(inputs["pop"], dtype=np.float32)
    n = len(pop)
    edges = inputs["neighbours"]
    neighbours = csr_matrix(
        ([w for _, _, w in edges], ([i for i, _, _ in edges], [j for _, j, _ in edges])),
        shape=(n, n),
        dtype=np.float32,
    )
    params = inputs["params"]
    weights = FusionWeights(**{
        field.name: params[field.name] for field in fields(FusionWeights) if field.name in params
    })
    ids = np.arange(n, dtype=np.int32)
    for key in ("first", "full"):
        table = inputs[key]
        vecs = np.asarray(table["values"], dtype=np.int8).reshape(n, table["cols"])
        scales = np.asarray(table["scales"], dtype=np.float32)
        w = replace(weights, dim=64, w_cf=0) if key == "first" else weights
        directions = item_directions(vecs, scales, w.dim)
        for case in cases:
            books = {
                book["id"]: book["rating"] or SHELVES[book["shelf"]]
                for book in case["profile"] if 0 <= book["id"] < n
            }
            split = csr_matrix(
                (list(books.values()), ([0] * len(books), list(books))),
                shape=(1, n),
                dtype=np.float32,
            )
            profile = profile_from_row(split, w.weights, w.min_weight)
            settings = case["settings"]
            scores = fused_scores(profile, neighbours, vecs, scales, pop, w, settings["gems"])
            order = mmr(ids, scores, directions, 1 - 0.7 * settings["varied"], settings["k"])
            case[key] = order.tolist()
            reasons = explain(int(order[0]), profile, neighbours, vecs, w=w, scale=scales)
            # Five decimals and sorted keys, as in the goldens the TypeScript tests read.
            case[f"{key}Reasons"] = [
                {k: round(v, 5) if k == "amount" else v for k, v in sorted(asdict(reason).items())}
                for reason in reasons
            ]
    return json.dumps(cases, separators=(",", ":"), sort_keys=True, ensure_ascii=False, allow_nan=False)


def main() -> None:
    outputs = {}
    for version, filename in (("open", "profiles.json"), ("goodreads", "profiles-binary.json")):
        path = HERE / "parity" / filename
        outputs[path] = refreshed(version, path)
    for path, content in outputs.items():
        temporary = path.with_suffix(".json.tmp")
        temporary.write_text(content, encoding="utf-8")
        temporary.replace(path)


if __name__ == "__main__":
    main()
