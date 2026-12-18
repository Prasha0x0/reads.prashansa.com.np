"""Pack the mood teacher and verify its single-query forward pass on CPU."""

from __future__ import annotations

import hashlib
import json
from collections import Counter
from collections.abc import Callable, Iterator, Sequence
from itertools import batched
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import polars as pl
from scipy.special import erf, softmax

from pustak import artifacts as wire
from pustak.text import work_text

# Each file uses an existing wire type. Dense matrices keep their native row order.
KINDS = {
    "emb": "emb",
    "scale": "scale",
    "dense": "emb",
    "dense-scale": "scale",
    "norm": "weights",
}


def shapes(meta: dict) -> Iterator[tuple[str, tuple[int, ...]]]:
    d, h = meta["dim"], meta["intermediate"]
    yield "embeddings.norm", (d,)
    for i in range(meta["layers"]):
        prefix = f"layers.{i}."
        if i or meta["first_attn_norm"]:
            yield prefix + "attn_norm", (d,)
        yield prefix + "attn.Wqkv", (3 * d, d)
        yield prefix + "attn.Wo", (d, d)
        yield prefix + "mlp_norm", (d,)
        yield prefix + "mlp.Wi", (2 * h, d)
        yield prefix + "mlp.Wo", (d, h)
    yield "final_norm", (d,)


def _quantize(x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    x = np.asarray(x, dtype=np.float32)
    maximum = np.max(np.abs(x), axis=1)
    scales = (maximum / 127).astype("<f2")
    if not np.isfinite(scales).all() or np.any((maximum > 0) & (scales == 0)):
        raise ValueError("Transformer row scale outside the float16 range")
    divisor = np.where(scales == 0, 1, scales).astype(np.float32)
    q = np.clip(np.rint(x / divisor[:, None]), -127, 127).astype(np.int8)
    return q, scales


def _store(directory: Path, role: str, suffix: str, payload: bytes) -> str:
    if len(payload) >= wire.LIMIT:
        raise ValueError(f"{role} exceeds the transformer file budget")
    digest = hashlib.sha256(payload).hexdigest()[:10]
    name = f"{role}.{digest}.{suffix}"
    (directory / name).write_bytes(payload)
    return name


def write_model(
    directory: Path,
    meta: dict,
    tokenizer,
    embeddings: np.ndarray,
    weight: Callable[[str], np.ndarray],
) -> dict:
    directory.mkdir(parents=True, exist_ok=True)
    files = {"tokenizer": _store(directory, "tokenizer", "json", tokenizer.to_str().encode("utf-8"))}

    def table(role: str, rows: int, cols: int, data: bytes) -> None:
        files[role] = _store(directory, role, "bin", wire.pack(KINDS[role], rows, cols, data))

    if embeddings.shape != (meta["vocab"], meta["dim"]):
        raise ValueError("Transformer embedding shape mismatch")
    emb, scale = _quantize(embeddings)
    table("emb", *emb.shape, emb.tobytes())
    table("scale", len(scale), 1, scale.tobytes())
    dense, scales, norms = bytearray(), bytearray(), bytearray()
    for name, shape in shapes(meta):
        x = weight(name)
        if x.shape != shape or not np.isfinite(x).all():
            raise ValueError(f"Invalid transformer weight {name}")
        if len(shape) == 1:
            gain = x.astype("<f2")
            if not np.isfinite(gain).all():
                raise ValueError(f"Nonfinite LayerNorm gain in {name}")
            norms.extend(gain.tobytes())
        else:
            q, s = _quantize(x)
            dense.extend(q.tobytes())
            scales.extend(s.tobytes())
    d = meta["dim"]
    table("dense", len(dense) // d, d, bytes(dense))
    table("dense-scale", len(scales) // 2, 1, bytes(scales))
    table("norm", len(norms) // 2, 1, bytes(norms))
    meta = meta | {"files": files}
    (directory / "query.json").write_text(json.dumps(meta) + "\n", encoding="utf-8")
    return meta


def read_model(directory: Path, meta: dict) -> dict[str, np.ndarray]:
    def read(role: str, rows: int, cols: int) -> np.ndarray:
        actual_rows, actual_cols, payload = wire.unpack(
            (directory / meta["files"][role]).read_bytes(), KINDS[role]
        )
        dtype = np.dtype("i1" if KINDS[role] == "emb" else "<f2")
        if (actual_rows, actual_cols, len(payload)) != (rows, cols, rows * cols * dtype.itemsize):
            raise ValueError(f"Wrong {role} table shape")
        return np.frombuffer(payload, dtype).astype(np.float32)

    v, d = meta["vocab"], meta["dim"]
    matrices = [shape for _, shape in shapes(meta) if len(shape) == 2]
    count = sum(r * c for r, c in matrices)
    dense = read("dense", count // d, d)
    scales = read("dense-scale", sum(r for r, _ in matrices), 1)
    norms = read("norm", sum(s[0] for _, s in shapes(meta) if len(s) == 1), 1)
    weights = {
        "embedding": read("emb", v, d).reshape(v, d) * read("scale", v, 1)[:, None],
    }
    a = b = c = 0
    for name, shape in shapes(meta):
        rows = shape[0]
        if len(shape) == 1:
            weights[name] = norms[c:c + rows]
            c += rows
        else:
            end = a + rows * shape[1]
            weights[name] = dense[a:end].reshape(shape) * scales[b:b + rows, None]
            a, b = end, b + rows
    return weights


def forward(meta: dict, w: dict[str, np.ndarray], ids: Sequence[int]) -> np.ndarray:
    d, heads = meta["dim"], meta["heads"]
    width = d // heads
    n = len(ids)
    if not 0 < n <= meta["max_length"]:
        raise ValueError("Invalid transformer sequence length")
    pos = np.arange(n, dtype=np.float32)[:, None]
    freq = meta["rope_theta"] ** (-np.arange(0, width, 2, dtype=np.float32) / width)
    angle = (pos * freq)[:, None, :]
    cos, sin = np.cos(angle), np.sin(angle)

    def rotate(x: np.ndarray) -> np.ndarray:
        a, b = np.split(x, 2, axis=-1)
        return np.concatenate((a * cos - b * sin, b * cos + a * sin), axis=-1)

    def norm(x: np.ndarray, name: str) -> np.ndarray:
        centered = x - x.mean(axis=-1, keepdims=True)
        var = np.mean(centered * centered, axis=-1, keepdims=True)
        return centered / np.sqrt(var + meta["eps"]) * w[name]

    x = norm(w["embedding"][list(ids)], "embeddings.norm")
    for i in range(meta["layers"]):
        p = f"layers.{i}."
        inputs = norm(x, p + "attn_norm") if p + "attn_norm" in w else x
        qkv = (inputs @ w[p + "attn.Wqkv"].T).reshape(n, 3, heads, width)
        q, k, v = (qkv[:, j] for j in range(3))
        scores = np.einsum("nhd,mhd->hnm", rotate(q), rotate(k)) / np.float32(np.sqrt(width))
        attn = np.einsum("hnm,mhd->nhd", softmax(scores, axis=-1), v)
        x = x + attn.reshape(n, d) @ w[p + "attn.Wo"].T
        a, b = np.split(norm(x, p + "mlp_norm") @ w[p + "mlp.Wi"].T, 2, axis=-1)
        x = x + (0.5 * a * (1 + erf(a / np.float32(np.sqrt(2)))) * b) @ w[p + "mlp.Wo"].T
    pooled = norm(x, "final_norm").mean(axis=0)
    return pooled / max(float(np.linalg.norm(pooled)), 1e-12)


def verify(actual: np.ndarray, reference: np.ndarray) -> dict:
    if actual.shape != reference.shape or actual.ndim != 2 or len(actual) == 0:
        raise ValueError("Expected paired query vectors")
    denominator = np.linalg.norm(actual, axis=1) * np.linalg.norm(reference, axis=1)
    cosine = np.einsum("ij,ij->i", actual, reference) / np.maximum(denominator, 1e-30)
    minimum = float(cosine.min())
    if not np.isfinite(cosine).all() or minimum <= 0.99:
        raise ValueError(f"Minimum packed teacher cosine {minimum:.7f} must exceed 0.99")
    return {
        "packed_teacher_cosine": float(cosine.mean()),
        "min_packed_teacher_cosine": minimum,
        "check_texts": len(actual),
    }


def load_teacher(source: Path):
    import torch
    from sentence_transformers import SentenceTransformer

    teacher = SentenceTransformer(
        str(source), device="cpu", local_files_only=True,
        model_kwargs={"attn_implementation": "eager", "torch_dtype": torch.float32},
    )
    teacher.float().eval()
    teacher.max_seq_length = 64
    return teacher


def prune(backend, cat: pl.DataFrame, queries: list[str], budget: int = 40_000):
    from tokenizers import Tokenizer

    from pustak.query import _prune_tokenizer

    original = Tokenizer.from_str(backend.to_str())
    original.no_padding()
    original.no_truncation()
    counts = Counter()

    def texts() -> Iterator[str]:
        yield from (work_text(row) for row in cat.iter_rows(named=True))
        yield from queries

    for batch in batched(texts(), 128, strict=False):
        for encoded in original.encode_batch(list(batch), add_special_tokens=False):
            counts.update(encoded.ids)
    return _prune_tokenizer(json.loads(original.to_str()), original, counts, budget, r"(?s:.+)")


def _rope_thetas(cfg) -> tuple[float, float]:
    """Global and local RoPE theta. Newer transformers keep them in rope_parameters."""
    params = getattr(cfg, "rope_parameters", None)
    if isinstance(params, dict) and "full_attention" in params:
        local = params.get("sliding_attention", params["full_attention"])
        return float(params["full_attention"]["rope_theta"]), float(local["rope_theta"])
    return float(cfg.global_rope_theta), float(cfg.local_rope_theta)


def build(teacher, cat: pl.DataFrame, site: Path, dim: int) -> tuple[dict, dict]:
    from tokenizers import Tokenizer

    from pustak.query import _calibration_texts

    model = teacher[0].auto_model
    cfg = model.config
    if cfg.model_type != "modernbert" or cfg.hidden_size != dim:
        raise ValueError("T1 requires ModernBERT in the catalogue vector space")
    if cfg.hidden_activation != "gelu" or cfg.local_attention < 2 * (64 - 1):
        raise ValueError("Unsupported ModernBERT activation or attention window")
    global_theta, local_theta = _rope_thetas(cfg)
    if global_theta != local_theta:
        raise ValueError("T1 requires matching local and global RoPE frequencies")
    if dim % (2 * cfg.num_attention_heads):
        raise ValueError("RoPE needs an even head dimension")
    if any(name.endswith(".bias") for name, _ in model.named_parameters()):
        raise ValueError("T1 expects bias-free ModernBERT weights")

    query_rows = cat.sample(n=min(cat.height, 4096), shuffle=True, seed=0)
    queries = _calibration_texts(query_rows)
    short = [q for q in queries if 0 < len(q.split()) <= 12]
    if not short:
        raise ValueError("No catalogue queries for T1 verification")
    sample_ids = np.random.default_rng(0).choice(len(short), min(64, len(short)), replace=False)
    checks = [short[i] for i in sample_ids]
    tok, old, stats = prune(teacher.tokenizer.backend_tokenizer, cat, queries)
    special = tok.encode("", add_special_tokens=True).ids
    pad = teacher.tokenizer.pad_token
    if len(special) != 2 or pad is None or tok.token_to_id(pad) is None:
        raise ValueError("Expected CLS, SEP and PAD tokens in the teacher tokenizer")
    cls, sep = special
    for text in checks:
        content = tok.encode(text, add_special_tokens=False).ids
        if tok.encode(text).ids != [cls, *content, sep]:
            raise ValueError("Unsupported tokenizer post-processor")
    unk = teacher.tokenizer.unk_token
    meta = {
        "encoder_kind": "t1", "vectors": "mood", "dim": dim, "vocab": len(old),
        "layers": cfg.num_hidden_layers, "intermediate": cfg.intermediate_size,
        "heads": cfg.num_attention_heads, "eps": cfg.norm_eps,
        "rope_theta": global_theta, "pooling": "mean", "normalize": True,
        "first_attn_norm": hasattr(model.layers[0].attn_norm, "weight"),
        "max_length": 64, "cls_id": cls, "sep_id": sep, "pad_id": tok.token_to_id(pad),
        "unk_id": None if unk is None else tok.token_to_id(unk),
    }
    state = model.state_dict()
    embeddings = state["embeddings.tok_embeddings.weight"][old].float().numpy()
    site.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=site.parent) as temporary:
        stage = Path(temporary)
        meta = write_model(
            stage, meta, tok, embeddings, lambda key: state[key + ".weight"].float().numpy(),
        )
        w = read_model(stage, meta)
        packed_tok = Tokenizer.from_file(str(stage / meta["files"]["tokenizer"]))
        packed_tok.enable_truncation(max_length=64)
        encoded = np.stack([forward(meta, w, packed_tok.encode(q).ids) for q in checks])
        reference = teacher.encode(
            checks, batch_size=16, normalize_embeddings=True, convert_to_numpy=True,
            show_progress_bar=False,
        )
        stats.update(verify(encoded, reference))
        site.mkdir(parents=True, exist_ok=True)
        for name in meta["files"].values():
            (stage / name).replace(site / name)
        (stage / "query.json").replace(site / "query.json")
    return meta, stats
