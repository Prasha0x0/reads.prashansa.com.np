"""Pack the mood teacher and verify its single-query forward pass on CPU."""

from __future__ import annotations

import hashlib
import json
from collections import Counter, defaultdict
from collections.abc import Callable, Iterator, Sequence
from itertools import batched
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import polars as pl
from scipy.special import erf, softmax

from pustak import artifacts as wire
from pustak.text import work_text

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


def _embedding_parts(meta: dict) -> Iterator[tuple[str, int, int]]:
    """Yield file keys and half-open row ranges in vocabulary order."""
    vocab = meta["vocab"]
    rows = meta.get("emb_shard_rows", vocab)
    if not 1 <= rows <= vocab:
        raise ValueError("Invalid transformer embedding shard size")
    for part, start in enumerate(range(0, vocab, rows)):
        yield "emb" if part == 0 else f"emb-{part}", start, min(start + rows, vocab)


def write_model(
    directory: Path,
    meta: dict,
    tokenizer,
    embeddings: np.ndarray,
    weight: Callable[[str], np.ndarray],
) -> dict:
    directory.mkdir(parents=True, exist_ok=True)
    files = {
        "tokenizer": _store(directory, "tokenizer", "json", tokenizer.to_str().encode("utf-8"))
    }

    def table(role: str, rows: int, cols: int, data: bytes, *, key: str | None = None) -> None:
        key = key or role
        files[key] = _store(directory, key, "bin", wire.pack(KINDS[role], rows, cols, data))

    v, d = meta["vocab"], meta["dim"]
    if embeddings.shape != (v, d):
        raise ValueError("Transformer embedding shape mismatch")
    # Each wire table has a 32-byte header and must be strictly smaller than LIMIT.
    max_rows = (wire.LIMIT - 32 - 1) // d
    if v > max_rows:
        meta = meta | {"emb_shard_rows": max_rows}
    scales = np.empty(v, dtype="<f2")
    for key, start, end in _embedding_parts(meta):
        q, scales[start:end] = _quantize(embeddings[start:end])
        table("emb", end - start, d, q.tobytes(), key=key)
    table("scale", v, 1, scales.tobytes())

    dense, dense_scales, norms = bytearray(), bytearray(), bytearray()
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
            dense_scales.extend(s.tobytes())
    table("dense", len(dense) // d, d, bytes(dense))
    table("dense-scale", len(dense_scales) // 2, 1, bytes(dense_scales))
    table("norm", len(norms) // 2, 1, bytes(norms))
    meta = meta | {"files": files}
    (directory / "query.json").write_text(json.dumps(meta) + "\n", encoding="utf-8")
    return meta


def read_model(directory: Path, meta: dict) -> dict[str, np.ndarray]:
    def read(role: str, rows: int, cols: int, *, key: str | None = None) -> np.ndarray:
        actual_rows, actual_cols, payload = wire.unpack(
            (directory / meta["files"][key or role]).read_bytes(), KINDS[role]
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
    embedding = np.empty((v, d), np.float32)
    emb_scale = read("scale", v, 1)
    for key, start, end in _embedding_parts(meta):
        rows = read("emb", end - start, d, key=key).reshape(end - start, d)
        np.multiply(rows, emb_scale[start:end, None], out=embedding[start:end])
    weights = {"embedding": embedding}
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
    """Encode one unpadded sequence, including its tokenizer boundary tokens."""
    d, heads = meta["dim"], meta["heads"]
    width = d // heads
    n = len(ids)
    if not 0 < n <= meta["max_length"]:
        raise ValueError("Invalid transformer sequence length")
    indices = np.asarray(ids)
    if indices.dtype.kind not in "iu" or np.any(indices < 0) or np.any(indices >= meta["vocab"]):
        raise ValueError("Token outside T1 embedding table")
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

    x = norm(w["embedding"][indices], "embeddings.norm")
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


def _cosines(actual: np.ndarray, reference: np.ndarray) -> np.ndarray:
    if actual.shape != reference.shape or actual.ndim != 2 or len(actual) == 0:
        raise ValueError("Expected paired query vectors")
    denominator = np.linalg.norm(actual, axis=1) * np.linalg.norm(reference, axis=1)
    return np.einsum("ij,ij->i", actual, reference) / np.maximum(denominator, 1e-30)


def verify(actual: np.ndarray, backbone: np.ndarray) -> dict:
    """Check packing fidelity on identical token sequences."""
    cosine = _cosines(actual, backbone)
    minimum = float(cosine.min())
    if not np.isfinite(cosine).all() or minimum < 0.99:
        raise ValueError(f"Minimum packed backbone cosine on identical IDs {minimum:.7f} < 0.99 "
                         "or nonfinite")
    return {
        "packed_backbone_cosine": float(cosine.mean()),
        "min_packed_backbone_cosine": minimum,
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


def _bpe_counts(spec: dict, counts: Counter, budget: int) -> Counter:
    """Reserve the merge operands needed to produce frequent BPE tokens."""
    model = spec["model"]
    vocab = model["vocab"]
    parents = defaultdict(set)
    prefix = model.get("continuing_subword_prefix") or ""
    for merge in model["merges"]:
        left, right = merge.split(" ") if isinstance(merge, str) else merge
        token = left + right.removeprefix(prefix)
        parents[vocab[token]].update((vocab[left], vocab[right]))

    # Keep the alphabet, including byte fallback symbols, and tokenizer additions.
    kept = {item["id"] for item in spec["added_tokens"]}
    kept.update(i for i in vocab.values() if i not in parents)
    if len(kept) > budget:
        raise ValueError("BPE alphabet and added tokens exceed the T1 vocabulary budget")
    for token, _ in counts.most_common():
        if token in kept:
            continue
        required = set()
        pending = [token]
        while pending:
            i = pending.pop()
            if i not in required and i not in kept:
                required.add(i)
                pending.extend(parents.get(i, ()))
        if len(kept) + len(required) <= budget:
            kept.update(required)
    return Counter({i: max(1, counts[i]) for i in sorted(kept)})


def _remap_processor(processor: dict | None, original, compact) -> None:
    """Translate embedded vocabulary IDs in the original tokenizer post-processor."""
    if processor is None:
        return

    def translate(index: int) -> int:
        token = original.id_to_token(index)
        mapped = None if token is None else compact.token_to_id(token)
        if mapped is None:
            raise ValueError(f"Missing post-processor token for teacher ID {index}")
        return mapped

    kind = processor["type"]
    if kind == "TemplateProcessing":
        for special in processor["special_tokens"].values():
            special["ids"] = [translate(i) for i in special["ids"]]
    elif kind in ("BertProcessing", "RobertaProcessing"):
        for key in ("cls", "sep"):
            processor[key][1] = translate(processor[key][1])
    elif kind == "Sequence":
        for item in processor["processors"]:
            _remap_processor(item, original, compact)
    elif kind != "ByteLevel":
        raise ValueError(f"Unsupported T1 tokenizer post-processor {kind}")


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
    spec = json.loads(original.to_str())
    if spec["model"]["type"] == "BPE":
        counts = _bpe_counts(spec, counts, budget)
    compact, _, stats = _prune_tokenizer(spec, original, counts, budget, r"(?s:.+)")

    # Take the teacher's processor from a fresh serialization. The pruner may edit spec.
    processor = json.loads(original.to_str())["post_processor"]
    _remap_processor(processor, original, compact)
    packed = json.loads(compact.to_str())
    packed.update(post_processor=processor, padding=None, truncation=None)
    compact = Tokenizer.from_str(json.dumps(packed))
    old = []
    for i in range(compact.get_vocab_size()):
        token = compact.id_to_token(i)
        source = None if token is None else original.token_to_id(token)
        if source is None:
            raise ValueError(f"Missing teacher embedding for compact token {i}")
        old.append(source)
    return compact, old, stats


def _rope_thetas(cfg) -> tuple[float, float]:
    """Read the bases for default full and sliding attention RoPE."""
    params = getattr(cfg, "rope_parameters", None)
    if isinstance(params, dict) and "full_attention" in params:
        full = params["full_attention"]
        local = params.get("sliding_attention") or full
        if any(p.get("rope_type", "default") != "default" for p in (full, local)):
            raise ValueError("T1 requires default RoPE")
        return float(full["rope_theta"]), float(local["rope_theta"])
    return float(cfg.global_rope_theta), float(cfg.local_rope_theta)


def _backbone_vectors(model, mapped: list[list[int]]) -> np.ndarray:
    """Mean-pool unpadded sequences in the teacher's vocabulary."""
    import torch

    with torch.inference_mode():
        pooled = []
        for ids in mapped:
            tokens = torch.tensor([ids], dtype=torch.long)
            hidden = model(input_ids=tokens, attention_mask=torch.ones_like(tokens))
            pooled.append(hidden.last_hidden_state[0].float().mean(dim=0))
        return torch.nn.functional.normalize(torch.stack(pooled), dim=-1).cpu().numpy()


def build(
    teacher, cat: pl.DataFrame, site: Path, dim: int, *, vocab_budget: int = 40_000,
) -> tuple[dict, dict]:
    from tokenizers import Tokenizer

    from pustak.query import _calibration_texts

    if vocab_budget < 1:
        raise ValueError("T1 vocabulary budget must be positive")
    model = teacher[0].auto_model
    cfg = model.config
    if cfg.model_type != "modernbert" or cfg.hidden_size != dim:
        raise ValueError("T1 requires ModernBERT in the catalogue vector space")
    # Every pair of active positions is at most 63 tokens apart.
    radius = getattr(cfg, "sliding_window", cfg.local_attention // 2)
    if cfg.hidden_activation != "gelu" or radius < 64:
        raise ValueError("Unsupported ModernBERT activation or attention window")
    global_theta, local_theta = _rope_thetas(cfg)
    if global_theta != local_theta:
        raise ValueError("T1 requires matching local and global RoPE frequencies")
    if dim % (2 * cfg.num_attention_heads):
        raise ValueError("RoPE needs an even head dimension")
    if getattr(cfg, "head_dim", None) not in (None, dim // cfg.num_attention_heads):
        raise ValueError("Unsupported ModernBERT rotary dimension")
    if any(name.endswith(".bias") for name, _ in model.named_parameters()):
        raise ValueError("T1 expects bias-free ModernBERT weights")

    query_rows = cat.sample(n=min(cat.height, 4096), shuffle=True, seed=0)
    queries = _calibration_texts(query_rows)
    short = [q for q in queries if 0 < len(q.split()) <= 12]
    if not short:
        raise ValueError("No catalogue queries for T1 verification")
    sample_ids = np.random.default_rng(0).choice(len(short), min(64, len(short)), replace=False)
    checks = [short[i] for i in sample_ids]
    backend = teacher.tokenizer.backend_tokenizer
    tok, old, stats = prune(backend, cat, queries, budget=vocab_budget)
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
        "vocab_budget": vocab_budget,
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
        packed_tok.enable_truncation(max_length=meta["max_length"])
        sequences = [packed_tok.encode(q).ids for q in checks]
        mapped = [[old[i] for i in ids] for ids in sequences]
        encoded = np.stack([forward(meta, w, ids) for ids in sequences])
        stats.update(verify(encoded, _backbone_vectors(model, mapped)))

        original = Tokenizer.from_str(backend.to_str())
        original.no_padding()
        original.enable_truncation(max_length=meta["max_length"])
        matches = sum(
            ids == entry.ids for ids, entry in zip(mapped, original.encode_batch(checks), strict=True)
        )
        reference = teacher.encode(
            checks, batch_size=16, normalize_embeddings=True, convert_to_numpy=True,
            show_progress_bar=False,
        )
        cosine = _cosines(encoded, reference)
        finite = np.isfinite(cosine).all()
        stats.update(
            tokenizer_id_match_rate=matches / len(checks),
            packed_teacher_cosine=float(cosine.mean()) if finite else None,
            min_packed_teacher_cosine=float(cosine.min()) if finite else None,
        )
        site.mkdir(parents=True, exist_ok=True)
        for name in meta["files"].values():
            (stage / name).replace(site / name)
        (stage / "query.json").replace(site / "query.json")
    return meta, stats
