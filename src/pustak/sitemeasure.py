"""Import a browser measurement into the site scoreboard."""

from __future__ import annotations

import argparse
import json
import re
from datetime import UTC, datetime
from pathlib import Path

from pustak.runs import start_run


def cli_sitemeasure(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak site-measure-import")
    parser.add_argument("file", type=Path)
    parser.add_argument("--runs", type=Path, help="Destination runs directory")
    args = parser.parse_args(argv)
    try:
        data = json.loads(args.file.read_text(encoding="utf-8"))
        timestamp = datetime.fromisoformat(data["measured_at"])
        if timestamp.tzinfo is None:
            raise ValueError("measured_at needs a UTC offset")
        if type(data["reference"]) is not bool:
            raise ValueError("reference must be a boolean")
        if type(data["runs"]) is not int or data["runs"] < 1:
            raise ValueError("runs must be a positive integer")
        if not isinstance(data["metrics"], dict) or not data["metrics"]:
            raise ValueError("metrics must be a nonempty object")
        config = {key: data[key] for key in ("url", "script", "profile", "runs")}
        config["day"] = timestamp.astimezone(UTC).date().isoformat()
        if "pair" in data:
            if not isinstance(data["pair"], str) or not re.fullmatch(r"pair-[0-9]{1,8}", data["pair"]):
                raise ValueError("pair must be an anonymous comparison label such as pair-1")
            config["pair"] = data["pair"]
        model = "reference" if data["reference"] else "measure"
        with start_run("site", "site", model, "measure", config, runs_dir=args.runs) as run:
            run.log(**data["metrics"])
    except (KeyError, OSError, TypeError, ValueError) as error:
        parser.exit(2, f"{parser.prog}: {error}\n")
    print(run.dir)
    return 0


cli_site_measure_import = cli_sitemeasure
