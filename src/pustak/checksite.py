"""Check the static deployment limits and the Git index."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path

from pustak import paths
from pustak.artifacts import LIMIT
from pustak.runs import start_run

# Preserve complete JSON strings when removing comments and trailing commas.
_TOKENS = re.compile(r'"(?:\\.|[^"\\])*"|//[^\r\n]*|/\*.*?\*/', re.S)
_COMMAS = re.compile(r'"(?:\\.|[^"\\])*"|,(?=\s*[}\]])', re.S)
_HASH = re.compile(r"[\w-]+\.([a-f0-9]{10})(?:\.[0-9]+)*\.(?:json|bin)|map\.([a-f0-9]{10})\.png")


def _config(path: Path, problems: list[str]) -> None:
    def inspect(pairs: list[tuple[str, object]]) -> dict:
        for key, _ in pairs:
            if key in {"route", "routes", "custom_domain", "run_worker_first"}:
                problems.append(f"{path} contains forbidden key {key}")
        return dict(pairs)

    try:
        source = path.read_text(encoding="utf-8-sig")
        source = _TOKENS.sub(lambda m: " " if m[0].startswith("/") else m[0], source)
        source = _COMMAS.sub(lambda m: "" if m[0] == "," else m[0], source)
        if not isinstance(json.loads(source, object_pairs_hook=inspect), dict):
            problems.append(f"{path} must contain a configuration object")
    except (OSError, ValueError) as exc:
        problems.append(f"Cannot read {path}: {exc}")


def _model(path: Path, root: Path, size: int, problems: list[str]) -> None:
    if size > LIMIT:
        problems.append(f"{path} exceeds 20 MiB ({size} bytes)")
    if path == root / "manifest.json":
        return
    match = _HASH.fullmatch(path.name)
    if not match:
        problems.append(f"Missing content hash in {path}")
    elif size <= LIMIT:
        with path.open("rb") as stream:
            if not hashlib.file_digest(stream, "sha256").hexdigest().startswith(match[1] or match[2]):
                problems.append(f"Content hash mismatch for {path}")


def _inspect(dist: Path, wrangler: Path, models: Path) -> tuple[list[str], dict]:
    problems = []
    count = total = maximum = part = 0
    if not dist.is_dir():
        problems.append(f"Missing dist directory {dist}")
    for path in sorted(dist.rglob("*")):
        if path.is_file():
            size = path.stat().st_size
            count += 1
            total += size
            maximum = max(maximum, size)
            if size >= 25 << 20:
                problems.append(f"{path} reaches the 25 MiB limit ({size} bytes)")
            if path.is_relative_to(dist / "models"):
                _model(path, dist / "models", size, problems)
                if path.name != "manifest.json":
                    part = max(part, size)
    if models.resolve() != (dist / "models").resolve():
        for path in sorted(models.rglob("*")):
            if path.is_file():
                _model(path, models, path.stat().st_size, problems)
    if count > 15000:
        problems.append(f"{dist} has {count} files (limit 15000)")
    if total > 300_000_000:
        problems.append(f"{dist} has {total} bytes (limit 300000000)")
    _config(wrangler, problems)
    try:
        base = wrangler.resolve().parent
        targets = {models.resolve(), base / "public/models", dist.resolve() / "models"}
        result = subprocess.run(
            ["git", "-C", str(base), "rev-parse", "--show-toplevel"],
            capture_output=True, encoding="utf-8", check=True,
        )
        root = Path(result.stdout.strip()).resolve()
        targets.add(root / "artifacts/site-models")
        specs = [str(p.relative_to(root)) for p in sorted(targets) if p.is_relative_to(root)]
        if specs:
            result = subprocess.run(
                ["git", "-C", str(root), "ls-files", "-z", "--", *specs],
                capture_output=True, encoding="utf-8", errors="replace", check=True,
            )
            problems.extend(f"Tracked model file {p}" for p in result.stdout.split("\0") if p)
    except (OSError, subprocess.SubprocessError) as exc:
        problems.append(f"Cannot check the Git index: {exc}")
    return problems, {
        "s5.ok": not problems, "s5.problems": problems, "s5.files": count,
        "s5.bytes": total, "s5.max_file_bytes": maximum, "s5.max_model_part_bytes": part,
    }


def check_site(dist: Path, wrangler: Path) -> list[str]:
    return _inspect(dist, wrangler, wrangler.parent / "public/models")[0]


def cli_check_site(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak check-site")
    parser.add_argument("--dist", type=Path, default=paths.ROOT / "site/dist")
    parser.add_argument("--models", type=Path, default=paths.ROOT / "site/public/models")
    args = parser.parse_args(argv)
    problems, metrics = _inspect(args.dist, args.dist.parent / "wrangler.jsonc", args.models)
    with start_run("site", "site", "check-site", "measure", vars(args)) as run:
        run.log(**metrics)
    for problem in problems:
        print(problem)
    return int(bool(problems))
