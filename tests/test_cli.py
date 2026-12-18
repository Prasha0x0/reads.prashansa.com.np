from __future__ import annotations

import re
import sys
from types import ModuleType

import pytest
from typer.testing import CliRunner

from pustak import __version__
from pustak.cli import app

runner = CliRunner()


def test_help_lists_every_subcommand() -> None:
    result = runner.invoke(app, ["--help"], terminal_width=120)
    assert result.exit_code == 0, result.output
    # CI terminals get coloured output; compare the plain words.
    words = re.sub(r"\x1b\[[0-9;]*m", "", result.output).split()
    commands = (
        "fetch catalogue interactions splits diagnostics evaluate tune train-encoder embed "
        "hybrid query bandit-sim layout export-site check-site scoreboard charts "
        "site-measure-import release version"
    ).split()
    for command in commands:
        assert command in words


def test_missing_module(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "pustak.fetch", None)
    result = runner.invoke(app, ["fetch", "--help"])
    assert result.exit_code == 2
    assert "not built yet" in result.output


def test_missing_function(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "pustak.fetch", ModuleType("pustak.fetch"))
    result = runner.invoke(app, ["fetch"])
    assert result.exit_code == 2
    assert "not built yet" in result.output


def test_forwards_arguments_and_exit_code(monkeypatch: pytest.MonkeyPatch) -> None:
    module = ModuleType("pustak.encoder")
    received = []

    def cli_train_encoder(argv: list[str]) -> int:
        received.extend(argv)
        return 7

    monkeypatch.setattr(module, "cli_train_encoder", cli_train_encoder, raising=False)
    monkeypatch.setitem(sys.modules, module.__name__, module)
    args = ["--track", "open", "pairs.parquet", "--help"]
    result = runner.invoke(app, ["train-encoder", *args])
    assert received == args
    assert result.exit_code == 7


def test_version() -> None:
    result = runner.invoke(app, ["version"])
    assert result.exit_code == 0
    assert result.output.strip() == __version__
