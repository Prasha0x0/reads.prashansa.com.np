"""Build, export and measure query encoders in the teacher's vector space."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from collections import Counter
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from importlib import import_module
from itertools import batched
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

import numpy as np
import polars as pl

from pustak import paths
from pustak.metrics import ndcg_at_k, recall_at_k
from pustak.mood import PCA_FILE as PCA_FILE
from pustak.mood import QUANTIZATION, MoodRows, browser_encode, save_pca, vector_digest
from pustak.mood import load_pca as load_pca
from pustak.mood import normalize as _normalize
from pustak.mood import project as project
from pustak.queryset import make_subject_queries, resolve_rules
from pustak.runs import iter_runs, start_run
from pustak.splits import load_split, split_sha256
from pustak.text import work_text
from pustak.vectors import MOOD, QUERY_SOURCES, hybrid_vectors, mood_encoder, vector_path

_LATIN = (
    r"\x21-\x7e\u00aa\u00ba\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f"
    r"\u1e00-\u1eff\u2c60-\u2c7f\ua722-\ua787\ua78b-\ua7dc\ua7f1-\ua7ff"
    r"\uab30-\uab5a\uab5c-\uab64\uab66-\uab69"
)
LATIN_DEVANAGARI = rf"^(?:##|▁)?[{_LATIN}\u0900-\u097f]+$"
SHIPPED_VARIANT = "q4"
VARIANTS = ("q1-40k", "q1-50k", "q2", "q3", "q4", "t1")
SHIPPED_VECTORS = MOOD
PCA_DIMS = 128
PCA_SEED = 0
PCA_SAMPLE = 50_000
Encoder = Callable[[list[str]], np.ndarray]
Projection = tuple[np.ndarray, np.ndarray]


def query_dir(track: str, vectors: str, variant: str) -> Path:
    """Keep candidates with track-specific training exclusions in separate directories."""
    if vectors == MOOD and variant in ("q3", "q4"):
        return paths.ART / "query" / f"{MOOD}-{track}-{variant}"
    return paths.ART / "query" / f"{MOOD if vectors == MOOD else track}-{variant}"


def _write_json(path: Path, data: dict) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _teacher_source(track: str, vectors: str) -> Path | str:
    if vectors == MOOD:
        return mood_encoder()
    if vectors == "finetuned":
        return paths.ART / f"encoder-{track}"

    from pustak.encoder import BASES

    base_runs = []
    for run in iter_runs():
        if run["kind"] != "embed" or run["track"] != track:
            continue
        if run.get("error") or not run.get("finished") or run.get("role") == "historical":
            continue
        config = run["config"]
        source = config.get("source")
        if (
            config.get("model", run["model"]) == "base"
            or source in BASES or source in BASES.values()
        ):
            base_runs.append(run)
    latest = max(base_runs, key=lambda r: (r["finished"], r["id"]), default=None)
    if latest is None:
        return BASES["bekko"]
    config = latest["config"]
    source = config.get("source") or config.get("base") or "bekko"
    return BASES.get(source, source)


def _stored_model(directory: Path):
    from safetensors.numpy import load_file
    from tokenizers import Tokenizer

    directory = Path(directory)
    config = json.loads((directory / "config.json").read_bytes())
    tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
    tensors = load_file(str(directory / "model.safetensors"))
    table = tensors["embeddings"]
    scale = tensors.get("scale")
    weights = tensors.get("weights")
    if scale is not None:
        if table.dtype != np.int8 or scale.dtype != np.float16 or scale.shape != (len(table),):
            raise ValueError("Expected int8 embeddings and one float16 scale per row")
    if "token_mapping" in tensors:
        mapping = tensors["token_mapping"].reshape(-1)
        if mapping.dtype.kind not in "iu" or np.any(mapping < 0) or np.any(mapping >= len(table)):
            raise ValueError("Invalid embedding row in token_mapping")
        table = table[mapping]
        if scale is not None:
            scale = scale[mapping]
        if weights is not None and weights.size != len(mapping):
            weights = weights.reshape(-1)[mapping]
    if table.ndim != 2 or table.shape[0] != tokenizer.get_vocab_size():
        raise ValueError("Tokenizer ids and embedding rows must agree")
    if weights is not None:
        weights = weights.reshape(-1)
        if weights.size != table.shape[0]:
            raise ValueError("Expected one weight per token")
    return tokenizer, table, scale, weights, bool(config.get("normalize", True))


def _model_files(directory: Path):
    tokenizer, table, scale, weights, normalize = _stored_model(directory)
    table = table.astype(np.float32, copy=False)
    if scale is not None:
        table *= scale[:, None]
    if weights is not None:
        weights = weights.astype(np.float32, copy=False)
    return tokenizer, table, weights, normalize


def fit_pca(
    vectors: np.ndarray, dims: int, *, seed: int = PCA_SEED, sample: int = PCA_SAMPLE
) -> tuple[np.ndarray, np.ndarray, float]:
    """Fit the mean and first principal directions of a fixed sample of unit rows."""
    vectors = np.asanyarray(vectors)
    if vectors.ndim != 2 or sample < 1:
        raise ValueError("Expected a matrix of item vectors and a positive sample size")
    n, width = vectors.shape
    rows = np.arange(n)
    if n > sample:
        rows = np.sort(np.random.default_rng(seed).choice(n, size=sample, replace=False))
    if not 1 <= dims <= min(width, len(rows)):
        raise ValueError(f"PCA needs 1 to {min(width, len(rows))} dimensions, not {dims}")
    x = _normalize(np.asarray(vectors[rows], dtype=np.float32)).astype(np.float64)
    if not np.isfinite(x).all():
        raise ValueError("Nonfinite item vectors")
    mean = x.mean(axis=0)
    _, values, directions = np.linalg.svd(x - mean, full_matrices=False)
    components = directions[:dims]
    signs = np.sign(components[np.arange(dims), np.abs(components).argmax(axis=1)])
    components *= np.where(signs == 0, 1.0, signs)[:, None]
    energy = float(np.sum(values**2))
    kept = float(np.sum(values[:dims] ** 2) / energy) if energy > 0 else 0.0
    return mean.astype(np.float32), components.astype(np.float32), kept


def _forward(tokenizer, table, weights, normalize: bool, texts: Sequence[str]) -> np.ndarray:
    vectors = np.zeros((len(texts), table.shape[1]), dtype=np.float32)
    unk = getattr(tokenizer.model, "unk_token", None)
    if isinstance(unk, str):
        unknown = tokenizer.token_to_id(unk)
    elif tokenizer.model.__class__.__name__ in {"Unigram", "WordLevel"}:
        model = json.loads(tokenizer.model.__getstate__())
        unknown = model.get("unk_id")
        if model.get("unk_token") is not None:
            unknown = tokenizer.token_to_id(model["unk_token"])
    else:
        unknown = None
    for i, encoded in enumerate(tokenizer.encode_batch(list(texts), add_special_tokens=False)):
        ids = np.asarray(encoded.ids, dtype=np.intp)
        ids = ids[np.asarray(encoded.attention_mask, dtype=bool)]
        if ids.size and (ids.min() < 0 or ids.max() >= len(table)):
            raise ValueError("Tokenizer produced an id outside the embedding table")
        if unknown is not None:
            ids = ids[ids != unknown]
        if ids.size:
            rows = table[ids]
            if weights is not None:
                rows = rows * weights[ids, None]
            vectors[i] = rows.mean(axis=0)
    return _normalize(vectors) if normalize else vectors


def encode_static(model_dir: Path, texts: list[str]) -> np.ndarray:
    """Encode texts using token ids, optional row weights and mean pooling."""
    return _forward(*_model_files(Path(model_dir)), texts)


def _processor_ids(processor: dict | None, translate: Callable[[int], int]) -> None:
    """Visit token ids without changing template sequence ids or type ids."""
    if not processor:
        return
    kind = processor["type"]
    if kind == "Sequence":
        for child in processor["processors"]:
            _processor_ids(child, translate)
    elif kind == "TemplateProcessing":
        for entry in processor["special_tokens"].values():
            entry["ids"] = [translate(i) for i in entry["ids"]]
    elif kind in {"BertProcessing", "RobertaProcessing"}:
        for field in ("cls", "sep"):
            processor[field][1] = translate(processor[field][1])


def _byte_decoder() -> dict[str, int]:
    visible = [*range(33, 127), *range(161, 173), *range(174, 256)]
    decoder = {chr(i): i for i in visible}
    for n, i in enumerate(sorted(set(range(256)).difference(visible))):
        decoder[chr(256 + n)] = i
    return decoder


def _uses_byte_level(component: dict | None) -> bool:
    if not component:
        return False
    return component["type"] == "ByteLevel" or any(
        _uses_byte_level(child) for child in component.get("pretokenizers", [])
    )


def _prune_tokenizer(document: dict, base, counts: Counter, budget: int, keep_pattern: str):
    from tokenizers import Tokenizer

    model = document["model"]
    kind = model["type"]
    if kind not in {"BPE", "WordPiece", "WordLevel", "Unigram"}:
        raise ValueError(f"Unsupported tokenizer model type for pruning: {kind}")
    vocab = base.get_vocab()
    added = document.get("added_tokens", [])
    specials = {entry["content"] for entry in added if entry["special"]}
    processor = document.get("post_processor")

    def keep_special(old_id: int) -> int:
        token = base.id_to_token(old_id)
        if token is None:
            raise ValueError(f"Unknown special token id {old_id}")
        specials.add(token)
        return old_id

    _processor_ids(processor, keep_special)
    padding = document.get("padding")
    if padding:
        keep_special(padding["pad_id"])
    if model.get("unk_token") is not None:
        specials.add(model["unk_token"])
    if model.get("unk_id") is not None:
        keep_special(model["unk_id"])

    forced = specials.union(entry["content"] for entry in added)
    chars = set()
    byte_tokens = set()
    parents = {}
    rules = []
    prefix = model.get("continuing_subword_prefix") or ""
    suffix = model.get("end_of_word_suffix") or ""
    if kind == "BPE":
        chars = {
            t for t in vocab
            if len(t) == 1 or len(t.removeprefix(prefix).removesuffix(suffix)) == 1
        }
        byte_tokens = {token for token in vocab if re.fullmatch(r"<0x[0-9A-Fa-f]{2}>", token)}
        forced.update(chars, byte_tokens)
        for merge in model["merges"]:
            left, right = merge.split(" ") if isinstance(merge, str) else merge
            result = left + right.removeprefix(prefix)
            rules.append((left, right, result, merge))
            parents.setdefault(result, (left, right))

    if missing := forced.difference(vocab):
        raise ValueError(f"Missing required tokenizer entries: {sorted(missing)}")
    if len(forced) > budget:
        raise ValueError(
            f"Vocabulary budget {budget} cannot hold {len(forced)} required tokens "
            f"(including {len(chars)} single-character and {len(byte_tokens)} byte tokens)"
        )

    decoder = _byte_decoder() if _uses_byte_level(document.get("pre_tokenizer")) else None

    def spelling(token: str) -> str:
        if decoder is None:
            return token
        try:
            return bytes(decoder[c] for c in token).decode("utf-8").lstrip(" ")
        except (KeyError, UnicodeDecodeError):
            return token

    allowed = re.compile(keep_pattern)
    regular = sorted(
        (t for t in vocab if t not in forced and allowed.fullmatch(spelling(t))),
        key=lambda t: (-counts[vocab[t]], vocab[t]),
    )
    kept = forced.copy()
    for token in regular:
        room = budget - len(kept)
        if not room:
            break
        if token in kept:
            continue
        needed = set()
        pending = [token]
        while pending and len(needed) <= room:
            t = pending.pop()
            if t in kept or t in needed:
                continue
            needed.add(t)
            if t in parents:
                pending.extend(parents[t])
            elif kind == "BPE" and not model.get("ignore_merges"):
                break
        else:
            if len(needed) <= room:
                kept.update(needed)

    ordered = sorted(kept, key=lambda t: (t not in specials, vocab[t]))
    new_ids = {token: i for i, token in enumerate(ordered)}
    old_ids = [vocab[token] for token in ordered]
    remap = {old: new for new, old in enumerate(old_ids)}
    if kind == "Unigram":
        scores = dict(model["vocab"])
        added_score = min(scores.values()) - 10.0
        model["vocab"] = [[token, scores.get(token, added_score)] for token in ordered]
        if model.get("unk_id") is not None:
            model["unk_id"] = remap[model["unk_id"]]
    else:
        model["vocab"] = new_ids
        if kind == "BPE":
            model["merges"] = [
                merge for left, right, result, merge in rules
                if left in kept and right in kept and result in kept
            ]
    for entry in added:
        entry["id"] = new_ids[entry["content"]]
    _processor_ids(processor, remap.__getitem__)
    if padding:
        padding["pad_id"] = remap[padding["pad_id"]]
    tokenizer = Tokenizer.from_str(json.dumps(document, ensure_ascii=False))
    if tokenizer.get_vocab() != new_ids:
        raise ValueError("Reloading the pruned tokenizer changed the token ids")
    stats = {
        "vocab": len(ordered),
        "forced_chars": len(chars),
        "forced_bytes": len(byte_tokens),
        "devanagari_tokens": sum(bool(re.search(r"[\u0900-\u097f]", spelling(t))) for t in ordered),
    }
    return tokenizer, old_ids, stats


def _teacher_encode(teacher, texts: list[str], dim: int) -> np.ndarray:
    from pustak.encoder import _encode

    return _encode(teacher, texts, dim, 64)


def _calibration_texts(rows: pl.DataFrame) -> list[str]:
    rng = np.random.default_rng(0)
    texts = {}
    for row in rows.iter_rows(named=True):
        words = (row.get("title") or "").split()
        if words:
            length = int(rng.integers(1, min(5, len(words)) + 1))
            start = int(rng.integers(0, len(words) - length + 1))
            texts[" ".join(words[start:start + length])] = None
            texts[" ".join(words)] = None
        for phrase in (*(row.get("subjects") or ()), *(row.get("genres") or ())):
            if phrase and phrase.strip():
                texts[" ".join(phrase.split())] = None
        text = work_text(row)
        if text:
            texts[text] = None
    return list(texts)


def _fit_map(static: Encoder, teacher: Encoder, texts: list[str], width: int, dim: int):
    """Fit normalized sentence directions using a ridge penalty toward the coordinate prefix."""
    gram = np.zeros((width, width), dtype=np.float64)
    cross = np.zeros((width, dim), dtype=np.float64)
    for batch in batched(texts, 256, strict=False):
        x = static(list(batch)).astype(np.float64)
        y = teacher(list(batch)).astype(np.float64)
        gram += x.T @ x
        cross += x.T @ y
    energy = np.trace(gram)
    if not np.isfinite(energy) or energy <= 0:
        raise ValueError("No finite nonzero static calibration vectors")
    penalty = 0.1 * energy / width
    np.fill_diagonal(gram, gram.diagonal() + penalty)
    diagonal = np.arange(min(width, dim))
    cross[diagonal, diagonal] += penalty
    transform = np.linalg.solve(gram, cross).astype(np.float32)
    if not np.isfinite(transform).all():
        raise ValueError("Nonfinite teacher alignment")
    return transform


def distil_static(
    model_dir: Path | str, vocab_size: int, dim: int, out: Path, *,
    keep_pattern: str = LATIN_DEVANAGARI,
) -> dict:
    """Distil float rows, fit them to teacher coordinates, then pack the selected rows."""
    from model2vec.distill import distill
    from safetensors.numpy import save_file

    from pustak.encoder import _load_model, quantize_int8

    if vocab_size <= 0 or dim <= 0:
        raise ValueError("Vocabulary size and dimension must be positive")
    cat = pl.read_parquet(paths.PROC / "catalogue.parquet")
    if cat.is_empty():
        raise ValueError("An empty catalogue cannot verify a static encoder")
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out.parent) as tmp:
        full = Path(tmp) / "full"
        stage = Path(tmp) / "pruned"
        stage.mkdir()
        model = distill(
            model_name=str(model_dir), vocabulary=None, pca_dims=None, token_remove_pattern=None,
            quantize_to="float32", trust_remote_code=True,
        )
        model.save_pretrained(str(full))
        del model
        original, table, weights, _ = _model_files(full)
        original.no_truncation()
        original.no_padding()
        original.save(str(stage / "tokenizer-unpruned.json"))
        document = json.loads(original.to_str())
        counts = Counter()
        texts = (work_text(row) for row in cat.iter_rows(named=True))
        for batch in batched(texts, 128, strict=False):
            for encoding in original.encode_batch(list(batch), add_special_tokens=False):
                counts.update(encoding.ids)
        tokenizer, old_ids, stats = _prune_tokenizer(
            document, original, counts, vocab_size, keep_pattern
        )
        tokenizer.save(str(stage / "tokenizer.json"))
        sample = cat.sample(n=min(cat.height, 16640), shuffle=True, seed=0)
        n_check = min(256, sample.height // 8)
        training = _calibration_texts(sample.slice(n_check))
        teacher = _load_model(model_dir)

        def target(batch: list[str]) -> np.ndarray:
            return _teacher_encode(teacher, batch, dim)

        def raw(batch: list[str]) -> np.ndarray:
            return _forward(original, table, weights, True, batch)

        transform = _fit_map(raw, target, training, table.shape[1], dim)
        aligned = table[old_ids] @ transform
        kept_weights = None if weights is None else weights[old_ids]
        quantized, scale = quantize_int8(aligned)
        tensors = {
            "embeddings": np.ascontiguousarray(quantized, dtype=np.int8),
            "scale": np.asarray(scale, dtype=np.float16).reshape(-1),
        }
        if kept_weights is not None:
            tensors["weights"] = kept_weights.astype(np.float16)
        save_file(tensors, str(stage / "model.safetensors"), metadata={"format": "np"})
        config = json.loads((full / "config.json").read_bytes())
        _write_json(stage / "config.json", config | {"normalize": True})
        packed = _model_files(stage)
        cosines = {}
        checks = _calibration_texts(sample.head(n_check))
        for chunk in batched(checks, 64, strict=False):
            batch = list(chunk)
            y = target(batch)
            x = raw(batch)
            before = _normalize(x @ transform)
            pruned = _forward(tokenizer, aligned, kept_weights, True, batch)
            actual = _forward(*packed, batch)
            comparisons = {
                "aligned_teacher_cosine": (before, y),
                "pruned_teacher_cosine": (pruned, y),
                "packed_teacher_cosine": (actual, y),
                "mean_cosine_vs_unpruned": (actual, before),
            }
            if x.shape[1] >= dim:
                comparisons["raw_teacher_cosine"] = (_normalize(x[:, :dim]), y)
            for key, (left, right) in comparisons.items():
                cosines.setdefault(key, []).extend(np.einsum("ij,ij->i", left, right))
        for key, values in cosines.items():
            stats[key] = float(np.mean(values, dtype=np.float64))
            if not np.isfinite(stats[key]):
                raise ValueError(f"Nonfinite {key} while verifying the static encoder")
        stats.update(
            bytes_int8=quantized.nbytes, calibration_texts=len(training), check_texts=len(checks)
        )
        _write_json(stage / "vocabulary-counts.json", stats)
        out.mkdir(parents=True, exist_ok=True)
        for path in stage.iterdir():
            path.replace(out / path.name)
    return stats


@contextmanager
def _training_checkpoint(directory: Path) -> Iterator[Path]:
    """Give model2vec float rows with their original pooling weights for Q2."""
    from safetensors import safe_open
    from safetensors.numpy import save_file

    with safe_open(str(directory / "model.safetensors"), framework="np") as f:
        packed = "scale" in f.keys()
    if not packed:
        yield directory
        return
    with TemporaryDirectory(dir=directory.parent) as tmp:
        checkpoint = Path(tmp)
        _, table, weights, _ = _model_files(directory)
        tensors = {"embeddings": table}
        if weights is not None:
            tensors["weights"] = weights.astype(np.float32, copy=False)
        save_file(tensors, str(checkpoint / "model.safetensors"), metadata={"format": "np"})
        for name in ("tokenizer.json", "config.json"):
            (checkpoint / name).write_bytes((directory / name).read_bytes())
        yield checkpoint


def train_static_pairs(
    model_dir: Path,
    pairs: pl.DataFrame,
    cat: pl.DataFrame,
    out: Path,
    *,
    seed: int = 0,
    teacher_vecs: np.ndarray | None = None,
) -> Path:
    """Fit the pair student from a distilled checkpoint and train-only work pairs."""
    from model2vec import StaticModel
    from transformers import set_seed

    set_seed(seed)
    texts = {row["id"]: work_text(row) for row in cat.iter_rows(named=True)}
    anchors = [texts[i] for i in pairs["anchor"]]
    positives = [texts[i] for i in pairs["positive"]]
    if not anchors:
        raise ValueError("Q2 requires at least one training pair")
    pair_class = None
    for module in ("model2vec.train", "model2vec.train.models", "model2vec"):
        try:
            pair_class = getattr(import_module(module), "StaticModelForPairSimilarity", None)
        except ImportError:
            continue
        if pair_class is not None:
            break
    if pair_class is not None:
        with _training_checkpoint(Path(model_dir)) as checkpoint:
            if hasattr(pair_class, "from_pretrained"):
                student = pair_class.from_pretrained(str(checkpoint))
            else:
                student = pair_class.from_static_model(StaticModel.from_pretrained(str(checkpoint)))
        student.fit(anchors, positives)
        model = student.to_static_model() if hasattr(student, "to_static_model") else student
    else:
        try:
            backend = import_module("tokenlearn")
        except ImportError:
            backend = None
        train = getattr(backend, "train_static_model", None)
        if not callable(train):
            raise NotImplementedError(
                "Q2 needs model2vec StaticModelForPairSimilarity or the tokenlearn "
                "teacher-vector training API (train_static_model). No supported API was found."
            )
        if teacher_vecs is None:
            raise ValueError("tokenlearn needs teacher item vectors aligned with catalogue ids")
        from tokenizers import Tokenizer

        model = train(
            texts=anchors,
            embeddings=np.asarray(teacher_vecs)[pairs["positive"].to_numpy()],
            tokenizer=Tokenizer.from_file(str(Path(model_dir) / "tokenizer.json")),
        )
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(out))
    _model_files(out)
    return out


def export_query_files(model_dir: Path, out_dir: Path) -> dict:
    """Write query tables in tokenizer id order."""
    from pustak.encoder import quantize_int8

    model_dir, out_dir = Path(model_dir), Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    built = model_dir / "site" / "query.json"
    if built.is_file():
        packed_meta = json.loads(built.read_bytes())
        if packed_meta.get("encoder_kind") == "t1":
            if out_dir.resolve() != built.parent.resolve():
                for name in packed_meta["files"].values():
                    (out_dir / name).write_bytes((built.parent / name).read_bytes())
                _write_json(out_dir / "query.json", packed_meta)
            return packed_meta

    _, table, scale, weights, normalize = _stored_model(model_dir)
    if scale is None:
        quantized, scale = quantize_int8(table.astype(np.float32, copy=False))
    else:
        quantized = table
    files = {"tokenizer": "tokenizer.json"}
    (out_dir / "tokenizer.json").write_bytes((model_dir / "tokenizer.json").read_bytes())
    arrays = {"emb": np.asarray(quantized, dtype="i1"), "scale": np.asarray(scale, dtype="<f2")}
    if weights is not None:
        arrays["weights"] = weights.astype("<f2")
    for key, array in arrays.items():
        payload = array.tobytes(order="C")
        digest = hashlib.sha256(payload).hexdigest()[:16]
        files[key] = f"{key}.{digest}.bin"
        (out_dir / files[key]).write_bytes(payload)
    meta = {"vocab": table.shape[0], "dim": table.shape[1], "normalize": normalize, "files": files}
    source = model_dir / "teacher.json"
    if source.is_file():
        meta["vectors"] = json.loads(source.read_bytes())["vectors"]
    _write_json(out_dir / "query.json", meta)
    return meta


def _site_model(site: Path):
    from tokenizers import Tokenizer

    meta = json.loads((site / "query.json").read_bytes())
    files = meta["files"]
    tokenizer = Tokenizer.from_file(str(site / files["tokenizer"]))
    table = np.fromfile(site / files["emb"], dtype="i1").reshape(meta["vocab"], meta["dim"])
    scale = np.fromfile(site / files["scale"], dtype="<f2").reshape(meta["vocab"], 1)
    weights = None
    if "weights" in files:
        weights = np.fromfile(site / files["weights"], dtype="<f2").reshape(meta["vocab"])
        weights = weights.astype(np.float32)
    return tokenizer, table * scale.astype(np.float32), weights, meta["normalize"]


def evaluate_queries(
    encode_fn: Encoder,
    vecs: np.ndarray,
    queries: pl.DataFrame,
    k: tuple[int, ...] = (20, 50),
    *,
    teacher_fn: Encoder | None = None,
    candidates: np.ndarray | None = None,
    projection: Projection | None = None,
    mood_rows: MoodRows | None = None,
) -> dict:
    """Rank both encoders against the same books. Lower ids win score ties."""
    if not k or min(k) < 1:
        raise ValueError("Cutoffs must be positive")
    ids = np.arange(len(vecs)) if candidates is None else np.unique(candidates)
    if np.any(ids < 0) or np.any(ids >= len(vecs)):
        raise ValueError("Candidate id outside the vector table")
    width = vecs.shape[1]
    if mood_rows is None:
        matrix = project(np.asarray(vecs[ids], dtype=np.float32), None)
        if projection is not None:
            matrix = project(matrix, projection)
    elif projection is not None:
        raise ValueError("Packed mood rows already specify their projection")
    cutoff = max(*k, 50)
    keys = [f"{metric}@{limit}" for limit in k for metric in ("recall", "ndcg")]
    if teacher_fn is not None:
        keys += ["teacher_recall@50", "teacher_ndcg@20", "overlap@50", "teacher_top50_ndcg@20"]
    totals = dict.fromkeys(keys, 0.0)
    count = 0

    def rankings(encode: Encoder, texts: list[str]) -> list[np.ndarray]:
        vectors = np.asarray(encode(texts), dtype=np.float32)
        if vectors.shape != (len(texts), width) or not np.isfinite(vectors).all():
            raise ValueError("Query vectors must be finite and in the catalogue vector space")
        if mood_rows is not None:
            return mood_rows.rank(vectors, ids, cutoff)
        if projection is not None:
            vectors = project(vectors, projection)
        order = np.argsort(-(vectors @ matrix.T), axis=1, kind="stable")[:, :cutoff]
        return [ids[row] if v.any() else ids[:0] for v, row in zip(vectors, order, strict=True)]

    for batch in queries.iter_slices(64):
        if not batch.height:
            continue
        texts = batch["query"].to_list()
        ranked = rankings(encode_fn, texts)
        reference = rankings(teacher_fn, texts) if teacher_fn is not None else None
        for i, targets in enumerate(batch["relevant"].to_list()):
            relevant = np.intersect1d(targets, ids) if candidates is not None else np.asarray(targets)
            if not relevant.size:
                continue
            count += 1
            if ranked[i].size:
                for limit in k:
                    totals[f"recall@{limit}"] += recall_at_k(ranked[i], relevant, limit)
                    totals[f"ndcg@{limit}"] += ndcg_at_k(ranked[i], relevant, limit)
            if reference is not None and reference[i].size:
                top = reference[i][:50]
                totals["teacher_recall@50"] += recall_at_k(top, relevant, 50)
                totals["teacher_ndcg@20"] += ndcg_at_k(top, relevant, 20)
                if ranked[i].size:
                    totals["overlap@50"] += recall_at_k(ranked[i], top, 50)
                    totals["teacher_top50_ndcg@20"] += ndcg_at_k(ranked[i], top, 20)
    return {
        **{key: value / count if count else None for key, value in totals.items()},
        "n_queries": count,
        "n_unjudged": queries.height - count,
    }


def _same_teacher(directory: Path, teacher: dict) -> bool:
    record = directory / "teacher.json"
    if record.is_file():
        return json.loads(record.read_bytes()) == teacher
    return teacher["vectors"] == "finetuned"


def _run_config(source: dict, track: str, model: str, selected_vectors: str, **details) -> dict:
    return source | details | {
        "track": track,
        "shipped": (
            model == SHIPPED_VARIANT and source["vectors"] == selected_vectors
            and "queries" in details
        ),
    }


def _memo(encode: Encoder) -> Encoder:
    """Encode each distinct text once, so a second ranking pass reuses the vectors."""
    cache: dict[str, np.ndarray] = {}

    def encoded(texts: list[str]) -> np.ndarray:
        missing = [text for text in dict.fromkeys(texts) if text not in cache]
        if missing:
            cache.update(zip(missing, np.asarray(encode(missing), dtype=np.float32), strict=True))
        if not texts:
            return np.asarray(encode([]), dtype=np.float32)
        return np.stack([cache[text] for text in texts])

    return encoded


def cli_query(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="pustak query")
    parser.add_argument("--track", choices=("open", "goodreads"))
    parser.add_argument("--variant", choices=VARIANTS, required=True)
    parser.add_argument("--vectors", choices=QUERY_SOURCES)
    parser.add_argument("--build", action="store_true")
    parser.add_argument("--eval", action="store_true")
    parser.add_argument("--labels", type=Path)
    parser.add_argument(
        "--t1-vocab", type=int, default=40_000, metavar="N",
        help="Maximum vocabulary size for a T1 build (default 40000)",
    )
    parser.add_argument(
        "--pca-dims", type=int,
        help=f"PCA width of the mood space (default {PCA_DIMS} for mood; 0 means no PCA)",
    )
    args = parser.parse_args(argv)
    variant = args.variant
    if args.t1_vocab < 1:
        parser.error("--t1-vocab must be positive")
    mood_student = variant in ("q3", "q4")
    mood_only = mood_student or variant == "t1"
    if args.track is None and not mood_only:
        parser.error("--track is required")
    track = args.track or "open"
    vectors = args.vectors or (MOOD if mood_only else hybrid_vectors(track))
    if mood_only and vectors != MOOD:
        parser.error(f"{variant.upper()} requires --vectors mood")
    pca_dims = args.pca_dims if args.pca_dims is not None else (
        PCA_DIMS if vectors == MOOD else 0
    )
    if pca_dims < 0:
        parser.error("--pca-dims must be zero or positive")
    if pca_dims and vectors != MOOD:
        parser.error("--pca-dims applies to --vectors mood")
    directory = paths.PROC / f"split-{track}"
    split = load_split(directory)
    sha = getattr(split, "sha256", None) or split_sha256(directory)
    vecs = np.load(vector_path(track, vectors), mmap_mode="r")
    encoder = _teacher_source(track, vectors)
    source = {
        "vectors": vectors,
        "source": (
            str(encoder) if vectors == "base"
            else Path(encoder).name if vectors == MOOD else f"encoder-{track}"
        ),
    }
    out = query_dir(track, vectors, variant)
    cat = pl.read_parquet(paths.PROC / "catalogue.parquet")
    build_stats = {}
    teacher = None
    if variant == "t1":
        from pustak import t1

        teacher = t1.load_teacher(Path(encoder))
        if args.build:
            _, build_stats = t1.build(
                teacher, cat, out / "site", vecs.shape[1], vocab_budget=args.t1_vocab,
            )
            _write_json(out / "teacher.json", source)
        elif not _same_teacher(out, source):
            raise ValueError("Rebuild T1 for the current teacher before evaluation")
    elif args.build and not mood_student:
        if variant == "q2":
            from pustak.encoder import make_pairs

            initial = query_dir(track, vectors, "q1-40k")
            if (
                not (initial / "model.safetensors").is_file()
                or not (initial / "tokenizer-unpruned.json").is_file()
                or not _same_teacher(initial, source)
            ):
                initial_stats = distil_static(encoder, 40000, vecs.shape[1], initial)
                build_stats["initial_distillation"] = initial_stats
                _write_json(initial / "teacher.json", source)
                if (initial / "site").is_dir():
                    export_query_files(initial, initial / "site")
            cfg = SimpleNamespace(seed=0, max_pairs_per_user=20, max_pairs=1_000_000)
            pairs = make_pairs(split, None, cfg)
            train_static_pairs(initial, pairs, cat, out, teacher_vecs=vecs)
        else:
            size = 40000 if variant == "q1-40k" else 50000
            build_stats = distil_static(encoder, size, vecs.shape[1], out)
        _write_json(out / "teacher.json", source)
    elif not args.build and not _same_teacher(out, source):
        raise ValueError(f"Rebuild {variant} with --build --vectors {vectors} before evaluation")

    projection = None
    pca_metrics = {}
    run_source = source.copy()
    if vectors == MOOD:
        if len(vecs) != cat.height:
            raise ValueError("Mood vectors and catalogue rows disagree")
        run_source.update(vector_sha256=vector_digest(vecs), quantization=QUANTIZATION)
    if pca_dims:
        mean, components, kept = fit_pca(vecs, pca_dims)
        projection = (mean, components)
        pca_metrics = {"pca_variance_kept": kept}

    def judgements() -> tuple[pl.DataFrame, pl.DataFrame]:
        labels = pl.read_parquet(args.labels) if args.labels else None
        return make_subject_queries(cat, split, labels=labels), resolve_rules(cat)

    frames = None
    if mood_student:
        from pustak.q3 import build_q3, judgement_digest

        frames = judgements()
        identity = {
            "judgements": judgement_digest(*frames),
            "split": sha,
            "pca_dims": pca_dims,
            "source": source,
            "vector_sha256": run_source["vector_sha256"],
            "quantization": QUANTIZATION,
        }
        if variant == "q4":
            identity["variant"] = "q4"
        if args.build:
            from pustak.encoder import _load_model

            teacher = _load_model(encoder)
            subjects, resolved = frames
            if variant == "q4":
                from pustak.q4 import build_q4

                build_stats = build_q4(
                    cat, vecs, subjects, resolved, projection, teacher, out, identity,
                )
            else:
                build_stats = build_q3(
                    cat, vecs, subjects, resolved, projection,
                    lambda texts: _teacher_encode(teacher, texts, vecs.shape[1]), out, identity,
                )
        else:
            record = out / "training.json"
            if not record.is_file() or json.loads(record.read_bytes()) != identity:
                raise ValueError(
                    f"Rebuild {variant.upper()} for the current judgements, split and mood vectors"
                )

    if vectors == MOOD:
        save_pca(out, projection, dims=pca_dims, seed=PCA_SEED, sample=PCA_SAMPLE,
                 rows=int(vecs.shape[0]), width=int(vecs.shape[1]),
                 vector_sha256=run_source["vector_sha256"])
    site = out / "site"
    meta = export_query_files(out, site)
    if variant == "t1":
        if meta.get("encoder_kind") != "t1":
            raise ValueError("Rebuild T1 before evaluation")
        run_source["t1_vocab"] = meta.get("vocab_budget", 40_000)
    sizes = {key: (site / name).stat().st_size for key, name in meta["files"].items()}
    sizes["metadata"] = (site / "query.json").stat().st_size
    size_metrics = {"size_bytes": sum(sizes.values()), "file_bytes": sizes, "vocab": meta["vocab"]}
    if args.build:
        config = _run_config(
            run_source, track, variant, SHIPPED_VECTORS, stage="build", pca_dims=pca_dims
        )
        with start_run("query", track, variant, "candidate", config,
                       split_sha256=sha, seeds=[0]) as run:
            stats = build_stats or {}
            run.log(**(size_metrics | pca_metrics | stats), counts=stats)
        if not args.eval:
            return 0

    if teacher is None:
        from pustak.encoder import _load_model

        teacher = _load_model(encoder)
    local = Path(encoder)
    teacher_size = sum(p.stat().st_size for p in local.rglob("*") if p.is_file()) \
        if local.is_dir() else None

    @_memo
    def reference(texts: list[str]) -> np.ndarray:
        if variant == "t1":
            return teacher.encode(
                texts, batch_size=16, normalize_embeddings=True, convert_to_numpy=True,
                show_progress_bar=False,
            )
        return _teacher_encode(teacher, texts, vecs.shape[1])

    subjects, resolved = judgements() if frames is None else frames
    handwritten = resolved.with_columns(
        pl.col("relevant").list.set_intersection(pl.lit(split.candidates.tolist())).cast(
            pl.List(pl.Int32)
        )
    )
    candidates = split.candidates
    rows = full_rows = None
    if vectors == MOOD:
        candidates = None
        texts = subjects["query"].to_list() + handwritten["query"].to_list()
        encoded = browser_encode(site, texts, vecs.shape[1])
        rows = MoodRows(vecs, projection)
        if projection is not None:
            full_rows = MoodRows(vecs, None)

        def student(texts: list[str]) -> np.ndarray:
            return np.stack([encoded[t] for t in texts])
    else:
        packed = _site_model(site)

        @_memo
        def student(texts: list[str]) -> np.ndarray:
            return _forward(*packed, texts)

    for name, frame in (("subject", subjects), ("handwritten", handwritten)):
        for lang in ("en", "ne", "hi"):
            selected = frame.filter(pl.col("lang") == lang)
            scores = evaluate_queries(
                student, vecs, selected, teacher_fn=reference, candidates=candidates,
                mood_rows=rows,
            )
            if projection is not None:
                full = evaluate_queries(
                    student, vecs, selected, teacher_fn=reference, candidates=candidates,
                    mood_rows=full_rows,
                )
                scores |= {
                    f"{key}_full": value for key, value in full.items()
                    if key not in ("n_queries", "n_unjudged")
                }
            for model, role in ((variant, "candidate"), ("teacher", "baseline")):
                config = _run_config(
                    run_source, track, model, SHIPPED_VECTORS, queries=f"{name}-{lang}",
                    candidate_count=len(vecs) if candidates is None else len(candidates),
                    pca_dims=pca_dims,
                )
                with start_run("query", track, model, role, config,
                               split_sha256=sha, seeds=[0]) as run:
                    run.save_table("queries", selected)
                    if name == "handwritten":
                        run.save_table("resolved", resolved.filter(pl.col("lang") == lang))
                    if model == variant:
                        run.log(**scores, **size_metrics, **pca_metrics)
                    else:
                        run.log(**{
                            "recall@50": scores["teacher_recall@50"],
                            "ndcg@20": scores["teacher_ndcg@20"],
                            "teacher_recall@50": scores["teacher_recall@50"],
                            **{
                                key: scores[key] for key in (
                                    "teacher_recall@50_full", "teacher_ndcg@20_full"
                                ) if key in scores
                            },
                            "n_queries": scores["n_queries"],
                            "n_unjudged": scores["n_unjudged"],
                            "size_bytes": teacher_size,
                        })
    return 0
