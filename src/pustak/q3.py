"""Train a static mood encoder using disjoint short texts and fixed book vectors."""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import polars as pl

from pustak.queryset import with_places
from pustak.text import norm_title

Projection = tuple[np.ndarray, np.ndarray]
Examples = dict[str, list[int]]
SEED = 0


def judgement_digest(*frames: pl.DataFrame) -> str:
    digest = hashlib.sha256()
    for frame in frames:
        rows = frame.select("lang", "query", "relevant").sort("lang", "query")
        for lang, text, books in rows.iter_rows():
            line = json.dumps([lang, text, sorted(books)], ensure_ascii=False)
            digest.update((line + "\n").encode("utf-8"))
        digest.update(b"\x00")
    return digest.hexdigest()


def _clean(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).split())


def _key(text: str) -> str:
    # Fold punctuation too, so punctuation and case variants cannot cross the split.
    return " ".join(re.findall(r"[^\W_]+", _clean(text).casefold(), flags=re.UNICODE))


def exclusions(*frames: pl.DataFrame) -> tuple[set[int], Callable[[str], bool]]:
    blocked: set[str] = set()
    books: set[int] = set()
    for frame in frames:
        for lang, text, relevant in frame.select("lang", "query", "relevant").iter_rows():
            key = _key(text)
            blocked.add(key)
            if lang == "en" and " set in " in key:
                for match in re.finditer(" set in ", key):
                    blocked.add(key[:match.start()])
            books.update(relevant)
    blocked.discard("")
    lengths = sorted({len(key.split()) for key in blocked})

    def permitted(text: str) -> bool:
        words = _key(text).split()
        if not words or len(words) > 16 or len(text) > 160:
            return False
        for length in lengths:
            if length > len(words):
                break
            if any(
                " ".join(words[i:i + length]) in blocked
                for i in range(len(words) - length + 1)
            ):
                return False
        return True

    return books, permitted


def training_examples(
    cat: pl.DataFrame, subjects: pl.DataFrame, handwritten: pl.DataFrame, *, seed: int = SEED,
) -> Examples:
    """Reserve the existing evaluation rows before sampling any vocabulary or targets."""
    books, permitted = exclusions(subjects, handwritten)
    rng = np.random.default_rng(seed)
    rows = with_places(cat.filter(~pl.col("id").is_in(sorted(books))))
    columns = ["id", "title", "subjects", "subject_places", "genres"]
    rows = rows.select(c for c in columns if c in rows.columns).sort("id")
    rows = rows.sample(n=min(60000, rows.height), shuffle=True, seed=seed)
    topics: Examples = {}
    extras: set[str] = set()
    for row in rows.iter_rows(named=True):
        item = row["id"]
        title = norm_title(row.get("title"))
        places = sorted({_clean(p) for p in row.get("subject_places") or () if p})
        phrases = {_clean(p) for p in row.get("subjects") or () if p}
        if places:
            place = places[int(rng.integers(len(places)))]
            phrases.update(f"{p} set in {place}" for p in sorted(phrases))
        phrases.update(_clean(p) for p in row.get("genres") or () if p)
        for phrase in sorted(phrases):
            if permitted(phrase):
                positives = topics.setdefault(phrase, [])
                needle = norm_title(phrase)
                if needle and needle not in title and len(positives) < 12:
                    positives.append(item)
        words = (row.get("title") or "").split()
        if words:
            size = int(rng.integers(1, min(len(words), 6) + 1))
            offset = int(rng.integers(len(words) - size + 1))
            phrase = _clean(" ".join(words[offset:offset + size])
            )
            if permitted(phrase):
                extras.add(phrase)

    def sample(pool: list[str], limit: int) -> list[str]:
        if len(pool) <= limit:
            return pool
        return [pool[i] for i in sorted(rng.choice(len(pool), limit, replace=False))]

    result = {p: topics[p] for p in sample(sorted(topics), 64000)}
    for text in sample(sorted(extras.difference(result)), 12000):
        result[text] = []
    words = Counter(w for text in result for w in text.split())
    for word, _ in words.most_common(20000):
        if word not in result and permitted(word):
            result[word] = []
    if not result:
        raise ValueError("No disjoint Q3 training texts in this catalogue")
    return result


def _tokenizer(texts: list[str], dim: int):
    from tokenizers import Tokenizer, models, normalizers, pre_tokenizers, trainers

    budget = min(40000, (20 * 1024**2 - 1024) // dim)
    tokenizer = Tokenizer(models.BPE(unk_token="[UNK]"))
    tokenizer.normalizer = normalizers.Sequence([normalizers.NFKC(), normalizers.Lowercase()])
    tokenizer.pre_tokenizer = pre_tokenizers.Whitespace()
    trainer = trainers.BpeTrainer(
        vocab_size=budget, min_frequency=2, special_tokens=["[UNK]"], show_progress=False,
        limit_alphabet=min(4096, budget - 1),
    )
    tokenizer.train_from_iterator(texts, trainer=trainer, length=len(texts))
    return tokenizer


def fit_table(
    tokens: list[list[int]],
    vocab: int,
    targets: np.ndarray,
    positives: list[list[int]],
    books: np.ndarray,
    projection: Projection | None,
    *,
    epochs: int = 18,
    seed: int = SEED,
    batch_size: int = 192,
    initial_rows: np.ndarray | None = None,
    validate: Callable[[int, np.ndarray], float] | None = None,
) -> np.ndarray:
    """Fit mean-pooled rows. Optionally select an epoch using held-out training data."""
    import torch
    import torch.nn.functional as F

    from pustak.query import project

    if not (len(tokens) == len(targets) == len(positives)) or not all(tokens):
        raise ValueError("Expected a nonempty bag and aligned targets for each query")
    if not tokens or targets.ndim != 2 or not np.isfinite(targets).all():
        raise ValueError("Expected finite training targets")
    rng = np.random.default_rng(seed)
    dim = targets.shape[1]
    if initial_rows is None:
        initial = rng.normal(0, 0.01, size=(vocab, dim)).astype("f4")
    else:
        initial = np.array(initial_rows, dtype="f4", copy=True)
        if initial.shape != (vocab, dim) or not np.isfinite(initial).all():
            raise ValueError("Initial token rows must be finite and match the student shape")
    table = torch.nn.EmbeddingBag.from_pretrained(
        torch.from_numpy(initial), freeze=False, mode="mean", sparse=True,
    )
    optimizer = torch.optim.Adagrad(table.parameters(), lr=0.035 if initial_rows is None else 0.008)
    teacher = torch.from_numpy(np.ascontiguousarray(targets, dtype=np.float32))
    if projection is not None:
        mean, components = map(torch.from_numpy, projection)

    def shipped(unit):
        if projection is None:
            return unit
        return F.normalize((unit - mean) @ components.T, dim=1)

    teacher_space = torch.from_numpy(project(targets, projection))
    book_ids = sorted({i for ids in positives for i in ids})
    if book_ids and (book_ids[0] < 0 or book_ids[-1] >= len(books)):
        raise ValueError("Training book id outside the vector table")
    from pustak.encoder import dequantize, quantize_int8

    bank = np.empty((len(book_ids), teacher_space.shape[1]), dtype=np.float32)
    for start in range(0, len(bank), 1024):
        ids = book_ids[start:start + 1024]
        unit = project(books[ids], None)
        bank[start:start + len(ids)] = dequantize(*quantize_int8(project(unit, projection)))
    bank = torch.from_numpy(bank)
    positions = {book: pos for pos, book in enumerate(book_ids)}
    choices = [[positions[i] for i in ids] for ids in positives]
    best_rows = None
    if validate is not None:
        best_score = validate(0, initial)
        if not np.isfinite(best_score):
            raise ValueError("Nonfinite initial validation score")
        best_rows = initial.copy()
        best_epoch = 0
    for epoch in range(epochs):
        order = rng.permutation(len(tokens))
        for start in range(0, len(order), batch_size):
            batch = order[start:start + batch_size]
            bags = [tokens[i] for i in batch]
            offsets = np.cumsum([0, *(len(bag) for bag in bags[:-1])], dtype=np.int64)
            indices = np.fromiter((t for bag in bags for t in bag), dtype=np.int64)
            output = F.normalize(table(torch.from_numpy(indices), torch.from_numpy(offsets)), dim=1)
            pred = shipped(output)
            target = teacher_space[batch]
            loss = 1 - (pred * target).sum(1).mean()
            loss = loss + 0.35 * (1 - (output * teacher[batch]).sum(1).mean())

            paired = [j for j, i in enumerate(batch) if choices[i]]
            if len(paired) > 1:
                candidates = sorted({
                    choices[batch[j]][int(rng.integers(len(choices[batch[j]])))] for j in paired
                })
                rows = bank[candidates]
                logits = (pred[paired] @ rows.T) / 0.07
                col = {book: k for k, book in enumerate(candidates)}
                labels = torch.zeros_like(logits)
                for j, local in enumerate(paired):
                    hits = [col[i] for i in choices[batch[local]] if i in col]
                    labels[j, hits] = 1 / len(hits)
                soft = ((target[paired] @ rows.T) / 0.07).softmax(dim=1)
                ranking = -((0.6 * labels + 0.4 * soft) * logits.log_softmax(1)).sum(1).mean()
                loss = loss + (0.12 if epoch < 2 else 0.25) * ranking
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
        completed = epoch + 1
        if validate is not None and (completed % 3 == 0 or completed == epochs):
            current = table.weight.detach().numpy()
            score = validate(completed, current)
            if not np.isfinite(score):
                raise ValueError("Nonfinite validation score")
            if score > best_score:
                best_rows = current.copy()
                best_epoch, best_score = completed, score
            elif completed - best_epoch >= 6:
                break
    result = table.weight.detach().numpy().copy() if best_rows is None else best_rows
    if initial_rows is None:
        seen = np.zeros(vocab, dtype=bool)
        for bag in tokens:
            seen[bag] = True
        result[~seen] = 0
    return result


def save_table(tokenizer, rows: np.ndarray, out: Path, identity: dict) -> int:
    from safetensors.numpy import save_file

    from pustak.encoder import quantize_int8
    from pustak.query import _write_json

    packed, scale = quantize_int8(rows)
    out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out.parent) as tmp:
        stage = Path(tmp) / "model"
        stage.mkdir()
        tokenizer.save(str(stage / "tokenizer.json"))
        save_file({"embeddings": packed, "scale": scale}, str(stage / "model.safetensors"))
        _write_json(stage / "config.json", {"normalize": True})
        _write_json(stage / "training.json", identity)
        _write_json(stage / "teacher.json", identity["source"])
        previous = Path(tmp) / "previous"
        if out.exists():
            out.rename(previous)
        try:
            stage.rename(out)
        except BaseException:
            if previous.exists():
                previous.rename(out)
            raise
    return packed.nbytes


def build_q3(
    cat: pl.DataFrame,
    vecs: np.ndarray,
    subjects: pl.DataFrame,
    handwritten: pl.DataFrame,
    projection: Projection | None,
    encode: Callable[[list[str]], np.ndarray],
    out: Path,
    identity: dict,
) -> dict:
    import torch

    examples = training_examples(cat, subjects, handwritten)
    texts = list(examples)
    tokenizer = _tokenizer(texts, vecs.shape[1])
    unknown = tokenizer.token_to_id("[UNK]")
    tokens = []
    usable = []
    for start in range(0, len(texts), 512):
        chunk = texts[start:start + 512]
        encoded = tokenizer.encode_batch(chunk, add_special_tokens=False)
        for text, encoding in zip(chunk, encoded, strict=True):
            bag = [i for i in encoding.ids if i != unknown]
            if bag:
                tokens.append(bag)
                usable.append(text)
    if not usable:
        raise ValueError("No Q3 training text contains a known token")
    targets = np.empty((len(usable), vecs.shape[1]), dtype=np.float32)
    threads = torch.get_num_threads()
    try:
        torch.set_num_threads(min(8, threads))
        for start in range(0, len(usable), 256):
            chunk = usable[start:start + 256]
            targets[start:start + len(chunk)] = encode(chunk)
        rows = fit_table(
            tokens, tokenizer.get_vocab_size(), targets, [examples[t] for t in usable],
            vecs, projection,
        )
    finally:
        torch.set_num_threads(threads)
    return {
        "training_texts": len(usable),
        "training_pairs": sum(len(examples[t]) for t in usable),
        "training_books": len({i for t in usable for i in examples[t]}),
        "judgements_sha256": identity["judgements"],
        "bytes_int8": save_table(tokenizer, rows, out, identity),
    }
