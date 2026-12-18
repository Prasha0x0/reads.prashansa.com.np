from __future__ import annotations

from importlib import import_module

import typer

from pustak import __version__

app = typer.Typer(help="Build and evaluate the Pustak book recommender.", add_completion=False)

_COMMANDS = {
    "fetch": ("fetch", "Download source files and record their checksums."),
    "reader": ("reader", "Select, fetch and build Standard Ebooks editions."),
    "catalogue": ("catalogue", "Build the shared book catalogue."),
    "interactions": ("interactions", "Map source interactions to catalogue works."),
    "splits": ("splits", "Build training, validation and test splits."),
    "diagnostics": ("diagnostics", "Summarize the data for a track."),
    "evaluate": ("evaluate", "Evaluate a recommender on a frozen split."),
    "tune": ("tune", "Tune model parameters using validation users."),
    "train-encoder": ("encoder", "Train a text encoder on reading pairs."),
    "embed": ("encoder", "Compute text vectors for catalogue works."),
    "hybrid": ("fusion", "Combine collaborative and text scores."),
    "query": ("query", "Build and evaluate a search query encoder."),
    "bandit-sim": ("bandit", "Simulate reader feedback across a session."),
    "layout": ("layout", "Compute coordinates for the taste map."),
    "export-site": ("export", "Export model files for the static site."),
    "check-site": ("checksite", "Check the static site against its file budgets."),
    "scoreboard": ("scoreboard", "Compare recorded results with acceptance targets."),
    "numbers": ("numbers", "Fill publication templates with recorded measurements."),
    "charts": ("charts", "Draw charts from recorded measurements."),
    "site-measure-import": ("sitemeasure", "Import site measurements into a run."),
    "release": ("release", "Prepare or upload release files."),
}


def _register(name: str, module: str, help_text: str) -> None:
    module_path = f"pustak.{module}"
    function_name = f"cli_{name.replace('-', '_')}"

    @app.command(
        name=name,
        help=help_text,
        add_help_option=False,
        context_settings={"allow_extra_args": True, "ignore_unknown_options": True},
    )
    def forward(ctx: typer.Context) -> None:
        try:
            target = import_module(module_path)
        except ModuleNotFoundError as exc:
            if exc.name != module_path:
                raise
            target = None
        entry = getattr(target, function_name, None)
        if entry is None:
            typer.echo(f"{name}: not built yet", err=True)
            raise typer.Exit(2)
        raise typer.Exit(entry(list(ctx.args)))


for _name, (_module, _help) in _COMMANDS.items():
    _register(_name, _module, _help)


@app.command()
def version() -> None:
    """Print the installed Pustak version."""
    typer.echo(__version__)
