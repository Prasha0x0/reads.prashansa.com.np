from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import optuna
import polars as pl
import pytest
from scipy import sparse

from pustak import encoder, paths, runs, tune


@pytest.fixture
def workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(paths, "ART", tmp_path / "artifacts")
    monkeypatch.setattr(paths, "PROC", tmp_path / "proc")
    monkeypatch.setattr(paths, "RUNS", tmp_path / "measurements" / "runs")
    monkeypatch.setattr(runs, "_git", lambda *args: None)
    paths.PROC.mkdir()
    return tmp_path


@pytest.mark.parametrize("mode", ["bakeoff", "tune"])
def test_encoder_trial_resume(
    mode: str, workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    split = SimpleNamespace(val_foldin=sparse.eye(3, format="csr"))
    monkeypatch.setattr(encoder, "_load_validation_split", lambda *args: split)
    monkeypatch.setattr(encoder, "_settings", lambda track: (encoder.EncoderConfig(), {}))
    monkeypatch.setattr(encoder, "split_sha256", lambda directory: "a" * 64)
    monkeypatch.setenv("PUSTAK_ENCODER_TRIALS", "2")
    pairs = pl.DataFrame({"anchor": [0], "positive": [1]})
    monkeypatch.setattr(encoder, "make_pairs", lambda *args: pairs)
    pl.DataFrame({"id": [0, 1]}).write_parquet(paths.PROC / "catalogue.parquet")
    calls = []

    def trial(cat, split, pairs, cfg, rows, directory, checkpoint_every):
        calls.append((cfg.base, cfg.lr))
        if len(calls) == 2:
            raise InterruptedError
        return {"ndcg@20": len(calls) / 10, "cold_recall@50": 0.25}

    monkeypatch.setattr(encoder, "_trial", trial)

    def invoke():
        if mode == "bakeoff":
            return encoder.bake_off("open", 100)
        return encoder.tune_encoder("open", {"lr": [1e-5, 2e-5, 3e-5]})

    with pytest.raises(InterruptedError):
        invoke()
    assert len([r for r in runs.iter_runs() if "error" not in r]) == 1
    winner = invoke()
    assert calls[0] != calls[1] == calls[2]
    assert len(calls) == 3
    records = [r for r in runs.iter_runs() if "error" not in r]
    assert sum(r["kind"].endswith("-trial") for r in records) == 2
    final, = [r for r in records if not r["kind"].endswith("-trial")]
    assert final["split_sha256"] == "a" * 64
    if mode == "bakeoff":
        assert winner == calls[-1][0] == final["metrics"]["winner"]
        assert [r["base"] for r in final["metrics"]["results"]] == list(encoder.BASES)
    else:
        assert final["kind"] == "tune" and final["config"]["part"] == "val"
        table = pl.read_parquet(paths.RUNS / final["id"] / "trials.parquet")
        assert table["number"].to_list() == [0, 1]
        assert table["value"].to_list() == [0.1, 0.3]
        assert winner["lr"] == calls[-1][1]


def test_train_encoder_native_checkpoint(
    workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HF_HUB_OFFLINE", "1")
    monkeypatch.setenv("HF_DATASETS_OFFLINE", "1")
    torch = pytest.importorskip("torch")
    st = pytest.importorskip("sentence_transformers")
    from sentence_transformers import models
    from transformers import TrainerCallback

    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    names = ["reed", "rush", "elm", "ash", "birch", "fir", "oak", "yew"]
    model = st.SentenceTransformer(
        modules=[models.BoW(names), models.Dense(in_features=8, out_features=8)], device="cpu"
    )
    base = workspace / "base"
    model.save_pretrained(str(base), create_model_card=False)
    cat = pl.DataFrame({"id": range(8), "title": names})
    pairs = pl.DataFrame({"anchor": [0, 2, 4, 6], "positive": [1, 3, 5, 7]})
    cfg = encoder.EncoderConfig(batch_size=2, epochs=1, seed=23)
    out = paths.ART / "encoder-open"
    checkpoints = []
    steps = []

    class StopOnce(TrainerCallback):
        def on_save(self, args, state, control, **kwargs):
            if len(checkpoints) == 1:
                raise InterruptedError

        def on_step_end(self, args, state, control, **kwargs):
            steps.append(state.global_step)

    original_train = st.SentenceTransformerTrainer.train

    def train(self, *, resume_from_checkpoint):
        self.args.max_steps = 2
        self.add_callback(StopOnce())
        checkpoints.append(resume_from_checkpoint)
        return original_train(self, resume_from_checkpoint=resume_from_checkpoint)

    monkeypatch.setattr(st.SentenceTransformerTrainer, "train", train)
    with pytest.raises(InterruptedError):
        encoder.train_encoder(str(base), pairs, cat, cfg, out, checkpoint_every=1)
    scratch = paths.ART / "encoder-open-ckpt"
    checkpoint = scratch / "checkpoint-1"
    assert (checkpoint / "optimizer.pt").is_file()
    assert (checkpoint / "scheduler.pt").is_file()
    assert (checkpoint / "rng_state.pth").is_file()
    assert json.loads((checkpoint / "trainer_state.json").read_bytes())["global_step"] == 1
    assert not out.exists()
    assert encoder.train_encoder(str(base), pairs, cat, cfg, out, checkpoint_every=1) == out
    assert checkpoints == [None, str(checkpoint)]
    assert steps == [1, 2]
    assert list(out.rglob("*.safetensors"))
    assert not scratch.exists()


def test_sasrec_resumes_at_next_epoch(
    workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    torch = pytest.importorskip("torch")
    from pustak.models.sasrec import SASRec

    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    train = sparse.csr_matrix(np.full((4, 5), 5, dtype=np.float32))
    params = dict(
        track="open", epochs=2, batch_size=4, dim=4, blocks=1, heads=1, negatives=2, seed=7,
    )
    calls = []
    checkpoint = paths.ART / "sasrec-open-0" / "epoch.pt"

    def held(self, holdout, pool):
        calls.append(self)
        if len(calls) == 2:
            raise InterruptedError
        # Select the second epoch in both executions.
        return float(len(calls))

    monkeypatch.setattr(SASRec, "_held_ndcg", held)
    threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        with torch.random.fork_rng(devices=[]):
            with pytest.raises(InterruptedError):
                SASRec().fit(train, trial=0, **params)
            assert torch.load(checkpoint, weights_only=True)["epoch"] == 1
            resumed = SASRec()
            resumed.fit(train, trial=0, **params)
            assert calls.count(resumed) == 1
            reference = SASRec()
            reference.fit(train, trial="reference", **params)
            for key, value in reference.net.state_dict().items():
                torch.testing.assert_close(resumed.net.state_dict()[key], value, atol=0, rtol=0)
    finally:
        torch.set_num_threads(threads)


def test_tune_journal_reopens_running_trial(
    workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    split = SimpleNamespace(
        train=sparse.eye(5, format="csr"), train_user_rows=5,
        val_foldin=sparse.eye(5, format="csr"), sha256="b" * 64,
    )
    monkeypatch.setattr(tune, "_load_validation_split", lambda *args: split)
    monkeypatch.setattr(tune, "fit_context", lambda *args: {})
    monkeypatch.setattr(tune, "run_eval", lambda *args, **kwargs: None)
    space = workspace / "space.toml"
    space.write_text('[params.x]\ntype = "float"\nlow = 0.0\nhigh = 1.0\n', encoding="utf-8")
    calls = []

    class Model:
        RESUMABLE = True

        def fit(self, train, x, trial, seed):
            self.x = x
            calls.append((trial, x))
            if len(calls) == 2:
                raise InterruptedError

    monkeypatch.setattr(tune, "get_model", lambda name: Model)
    monkeypatch.setattr(
        tune, "evaluate", lambda model, *args, **kwargs: SimpleNamespace(metrics={"ndcg@20": model.x})
    )

    def invoke():
        return tune.tune("sasrec", "open", 3, seed=13, space_file=space, run_test=False)

    with pytest.raises(InterruptedError):
        invoke()
    journal = paths.ART / "tune-open-sasrec" / "journal.log"
    storage = optuna.storages.JournalStorage(
        optuna.storages.journal.JournalFileBackend(str(journal))
    )
    name, = optuna.study.get_all_study_names(storage)
    study = optuna.load_study(study_name=name, storage=storage)
    assert [t.state.name for t in study.trials] == ["COMPLETE", "RUNNING"]
    best = invoke()
    assert calls[1] == calls[2]
    assert len(calls) == 5
    assert [t.state.name for t in study.trials] == ["COMPLETE"] * 3
    reference = optuna.create_study(direction="maximize", sampler=optuna.samplers.TPESampler(seed=13))
    reference.optimize(lambda t: t.suggest_float("x", 0.0, 1.0), n_trials=3)
    assert [t.params for t in study.trials] == [t.params for t in reference.trials]
    assert best == reference.best_params
    assert invoke() == best
    assert len(study.trials) == 3
    assert len(calls) == 6
