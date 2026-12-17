"""Write a deterministic model, rankings and reference explanations for both passes."""

from __future__ import annotations

import os
from dataclasses import asdict, replace
from pathlib import Path
from shutil import copyfile

import numpy as np
from scipy.sparse import csr_matrix, vstack

from pustak import artifacts as wire
from pustak.encoder import quantize_int8
from pustak.export import Writer, json_bytes
from pustak.fusion import (
    FusionWeights,
    explain,
    fused_scores,
    item_directions,
    mmr,
    profile_from_row,
    ranked_ids,
)

DEST = Path(__file__).resolve().parents[1] / "site/tests/fixtures/parity"


def build(root: Path) -> None:
    rng = np.random.default_rng(517)
    n, width = 96, 96
    raw = rng.integers(-64, 65, size=(n, width)).astype(np.float32)
    raw[:, 64:] *= 4
    raw[-1] = 0
    q, scales = quantize_int8(raw)
    prefix, factors = quantize_int8(raw[:, :64])
    scales = scales.astype("<f2")
    factors = factors.astype("<f2")
    writer = Writer(root, "open")
    for part, start in enumerate(range(0, n, 32)):
        writer.put("vec", wire.vector_bytes(q[start:start + 32]), "bin", f".{part}",
                   start=start, rows=32)
    writer.put("vec64", wire.vector_bytes(prefix, factors), "bin")
    writer.put("vecscale", wire.pack("vecscale", n, 1, scales.tobytes()), "bin")
    ids = np.arange(n)
    matrix = csr_matrix(
        (rng.uniform(0.1, 1, 3 * n), (np.tile(ids, 3), np.concatenate([
            (ids + delta) % n for delta in (1, 7, 23)
        ]))), shape=(n, n),
    )
    for part, (start, data) in enumerate(wire.csr_parts(matrix, limit=550)):
        writer.put("cf", data, "bin", f".{part}", start=start, rows=wire.unpack(data, "cf")[0])
    decoded = vstack(
        [wire.read_csr(root / r["path"]) for r in writer.groups["cf"]], format="csr"
    )
    shared = Writer(root, "shared")
    popularity = rng.permutation(n).astype("<u2") * np.uint16(613)
    maximum = 4.5
    pop = popularity.astype(np.float32) * (maximum / 65535)
    writer.groups["pop"] = [shared.put("pop", wire.pack("pop", n, 1, popularity.tobytes()), "bin")]
    pca = np.vstack([np.eye(64, width), np.zeros(width)]).astype("<f4")
    writer.put("pca64", wire.pack("pca64", 64, width, pca.tobytes()), "bin")
    rating = FusionWeights(0.48, 0.67, 0.21, 3, 80, 0.38)
    binary = replace(rating, weights="binary", min_weight=4, w_txt=0.1)
    rows = [[i, f"OL{i}W", f"Book {i}", "", None, None, None, [], None] for i in range(n)]
    catalogue = shared.table("catalogue", rows, ".0", start=0, rows=n)
    versions = {
        track: {
            "default": track == "open", "dim": width, "params": asdict(w) | {"cf": "rp3beta"},
            "pop_max": maximum, "files": writer.groups, "runs": [], "card": "",
        }
        for track, w in (("open", rating), ("goodreads", binary))
    }
    manifest = {
        "schema": 1, "built": "2026-12-17T00:00:00+00:00",
        "catalogue": {"n": n, "files": [catalogue]}, "versions": versions,
    }
    (root / "manifest.json").write_bytes(json_bytes(manifest))
    ratings = [5, 4, 3, 2, 1, 0, 0, 0, 0]
    shelves = ["read"] * 6 + ["current", "to_read", "dnf"]
    split_values = np.array([5, 4, 3, 2, 1, 4, 3, 2, -1], dtype=np.int8)
    cases: dict[str, list[dict]] = {"rating": [], "binary": []}
    for case in range(20):
        count = case % 8
        items = np.sort(rng.choice(n, count, replace=False))
        tags = [(case + j) % len(ratings) for j in range(count)]
        if case == 1:
            tags = [4]
        row = csr_matrix((split_values[tags], items, [0, count]), shape=(1, n))
        books = [
            {"id": int(i), "shelf": shelves[t], "rating": ratings[t], "source": "import"}
            for i, t in zip(items, tags, strict=True)
        ]
        gems = (case % 5) / 4
        varied = 0.4 if count >= 3 and case % 3 == 0 else 0
        for w in (rating, binary):
            profile = profile_from_row(row, w.weights, w.min_weight)
            entry = {"profile": books, "settings": {"gems": gems, "varied": varied, "k": 50}}
            for key, vec, scale, params in (
                ("first", prefix, factors, replace(w, dim=64, w_cf=0)),
                ("full", q, scales, w),
            ):
                scores = fused_scores(profile, decoded, vec, scale, pop, params, gems)
                order = ranked_ids(ids, scores, 50)
                if varied:
                    directions = item_directions(vec, scale, params.dim)
                    order = mmr(ids, scores, directions, 1 - 0.7 * varied, 50)
                entry[key] = order.tolist()
                assert len(order) == 50
                reasons = explain(int(order[0]), profile, decoded, vec, w=params, scale=scale)
                entry[f"{key}Reasons"] = [
                    asdict(reason) | {"amount": round(reason.amount, 5)} for reason in reasons
                ]
            cases[w.weights].append(entry)
    (root / "profiles.json").write_bytes(json_bytes(cases["rating"]))
    (root / "profiles-binary.json").write_bytes(json_bytes(cases["binary"]))


def snapshot(root: Path) -> dict[Path, bytes]:
    return {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}


def test_site_parity(tmp_path: Path) -> None:
    build(tmp_path)
    generated = snapshot(tmp_path)
    assert sum(map(len, generated.values())) < 300_000
    if os.environ.get("PUSTAK_CHECK_PARITY") == "1":
        assert snapshot(DEST) == generated
    else:
        for path in generated:
            dest = DEST / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            copyfile(tmp_path / path, dest)
        for path in snapshot(DEST).keys() - generated.keys():
            (DEST / path).unlink()
