"""Transfer the teacher's token embeddings and distil topic and free-form queries."""

from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

import numpy as np
import polars as pl

from pustak.mood import project
from pustak.q3 import (
    SEED,
    Examples,
    Projection,
    _clean,
    exclusions,
    fit_table,
    save_table,
    training_examples,
)
from pustak.queryset import QUERY_SCHEMA


def _sample(pool: list[str], count: int, rng: np.random.Generator) -> list[str]:
    pool = sorted(pool)
    if len(pool) <= count:
        return pool
    return [pool[i] for i in sorted(rng.choice(len(pool), count, replace=False))]


def prose_examples(cat: pl.DataFrame, *reserved: pl.DataFrame) -> dict[str, int]:
    """Keep the originating work for each excerpt or synthetic request."""
    blocked, permitted = exclusions(*reserved)
    columns = ["id", "description", "title", "subjects", "genres"]
    rows = cat.select(c for c in columns if c in cat.columns)
    rows = rows.filter(~pl.col("id").is_in(sorted(blocked))).sort("id")
    rows = rows.sample(n=min(80000, rows.height), shuffle=True, seed=SEED)
    rng = np.random.default_rng(SEED)
    excerpts: dict[str, int] = {}
    requests: dict[str, int] = {}
    templates = (
        "a book about {}", "stories that explore {}", "I'm looking for something about {}",
        "a novel dealing with {}", "what can I read about {}", "books featuring {}",
    )
    for row in rows.iter_rows(named=True):
        item = row["id"]
        description = (row.get("description") or "")[:2400]
        clauses = [
            words for part in re.split(r"[.!?;\n]+", description)
            if len(words := part.split()) >= 4
        ]
        if clauses:
            for i in rng.permutation(len(clauses))[:2]:
                words = clauses[i]
                length = min(len(words), int(rng.integers(7, 16)))
                start = int(rng.integers(len(words) - length + 1))
                phrase = _clean(" ".join(words[start:start + length]))
                if permitted(phrase):
                    excerpts.setdefault(phrase, item)
        topics = sorted({
            _clean(p) for p in (*(row.get("subjects") or ()), *(row.get("genres") or ()))
            if p and permitted(p)
        })
        if topics:
            topic = topics[int(rng.integers(len(topics)))]
            template = templates[int(rng.integers(len(templates)))]
            for phrase in (
                template.format(topic),
                f"{_clean(row.get('title') or '')} {topic}".strip(),
            ):
                if permitted(phrase):
                    requests.setdefault(phrase, item)
    result = {p: excerpts[p] for p in _sample(list(excerpts), 36000, rng)}
    for phrase in _sample(list(requests.keys() - result.keys()), 24000, rng):
        result[phrase] = requests[phrase]
    return result


def mixed_corpus(
    cat: pl.DataFrame, subjects: pl.DataFrame, handwritten: pl.DataFrame,
) -> tuple[Examples, list[str], list[str], int]:
    """Choose development queries on eligible data, then reserve them before fitting."""
    topics = training_examples(cat, subjects, handwritten)
    prose = prose_examples(cat, subjects, handwritten)
    rng = np.random.default_rng(SEED)
    topic_pool = [p for p, ids in topics.items() if ids]
    prose_pool = [p for p in prose if p not in topics and len(p.split()) >= 4]
    if min(len(topic_pool), len(prose_pool)) < 2:
        raise ValueError("Q4 needs multiple disjoint topic and free-form examples")
    dev_topics = _sample(topic_pool, min(384, max(1, len(topic_pool) // 30)), rng)
    dev_prose = _sample(prose_pool, min(384, max(1, len(prose_pool) // 30)), rng)
    dev = pl.DataFrame(
        [(p, "en", topics[p]) for p in dev_topics]
        + [(p, "en", [prose[p]]) for p in dev_prose],
        schema=QUERY_SCHEMA, orient="row",
    )
    reserved = pl.concat([subjects.select(list(QUERY_SCHEMA)), dev])
    del topics, prose
    train = training_examples(cat, reserved, handwritten)
    freeform = prose_examples(cat, reserved, handwritten)
    added = 0
    for phrase in freeform:
        if phrase not in train:
            # Excerpts and synthetic requests receive teacher directions. Their
            # source book alone does not establish a relevance judgement.
            train[phrase] = []
            added += 1
    return train, dev_topics, dev_prose, added


def _lexicon(teacher, texts: list[str], dim: int):
    import torch
    from tokenizers import Tokenizer

    from pustak.query import LATIN_DEVANAGARI, _prune_tokenizer

    transformer = teacher[0]
    hf = transformer.tokenizer
    backend = getattr(hf, "backend_tokenizer", None)
    if backend is None:
        raise ValueError("Q4 requires the mood teacher's fast tokenizer")
    base = Tokenizer.from_str(backend.to_str())
    base.no_truncation()
    base.no_padding()
    counts = Counter()
    for start in range(0, len(texts), 512):
        for row in base.encode_batch(texts[start:start + 512], add_special_tokens=False):
            counts.update(row.ids)
    budget = min(40000, (20 * 1024**2 - 1024) // dim)
    tokenizer, ids, _ = _prune_tokenizer(
        json.loads(base.to_str()), base, counts, budget, LATIN_DEVANAGARI,
    )
    # The mapping is from the teacher's own tokenizer, before catalogue calibration.
    embeddings = transformer.auto_model.get_input_embeddings().weight.detach()
    if max(ids) >= embeddings.shape[0]:
        raise ValueError("The mood teacher's tokenizer and input embeddings disagree")
    indices = torch.tensor(ids, dtype=torch.long, device=embeddings.device)
    lexicon = embeddings.index_select(0, indices).float().cpu().numpy()
    return tokenizer, lexicon


def _bags(tokenizer, texts: list[str]) -> list[list[int]]:
    model = json.loads(tokenizer.to_str())["model"]
    unknown = model.get("unk_id")
    if model.get("unk_token") is not None:
        unknown = tokenizer.token_to_id(model["unk_token"])
    result = []
    for start in range(0, len(texts), 512):
        for row in tokenizer.encode_batch(texts[start:start + 512], add_special_tokens=False):
            result.append([i for i in row.ids if i != unknown])
    return result


def aligned_rows(
    lexicon: np.ndarray, bags: list[list[int]], targets: np.ndarray,
) -> np.ndarray:
    """Fit an affine ridge map on weighted means and fold it into individual rows."""
    lexicon = project(lexicon, None)
    counts = np.zeros(len(lexicon), dtype=np.float64)
    for bag in bags:
        np.add.at(counts, bag, 1)
    weights = (1 + counts / (0.002 * max(1, counts.sum()))) ** -0.5
    weights = weights.astype(np.float32)
    rng = np.random.default_rng(SEED)
    ids = rng.choice(len(bags), min(24576, len(bags)), replace=False)
    x = np.stack([np.average(lexicon[bags[i]], axis=0, weights=weights[bags[i]]) for i in ids])
    x = x.astype(np.float64)
    y = targets[ids].astype(np.float64)
    x_mean, y_mean = x.mean(0), y.mean(0)
    x -= x_mean
    y -= y_mean
    gram = x.T @ x
    penalty = max(1e-8, 0.05 * gram.trace() / len(gram))
    np.fill_diagonal(gram, gram.diagonal() + penalty)
    transform = np.linalg.solve(gram, x.T @ y).astype(np.float32)
    bias = (y_mean - x_mean @ transform).astype(np.float32)
    return (lexicon @ transform + bias) * weights[:, None]


def build_q4(
    cat: pl.DataFrame,
    vecs: np.ndarray,
    subjects: pl.DataFrame,
    handwritten: pl.DataFrame,
    projection: Projection | None,
    teacher,
    out: Path,
    identity: dict,
) -> dict:
    import torch

    from pustak.encoder import dequantize, quantize_int8
    from pustak.query import _teacher_encode

    examples, dev_topics, dev_prose, prose_count = mixed_corpus(cat, subjects, handwritten)
    dim = vecs.shape[1]
    texts = list(examples)
    threads = torch.get_num_threads()
    history = []
    try:
        torch.set_num_threads(min(8, threads))
        tokenizer, lexicon = _lexicon(teacher, texts, dim)
        tokens = _bags(tokenizer, texts)
        usable = [text for text, bag in zip(texts, tokens, strict=True) if bag]
        tokens = [bag for bag in tokens if bag]
        if not usable:
            raise ValueError("No Q4 training query contains a known token")
        targets = np.empty((len(usable), dim), dtype=np.float32)
        for start in range(0, len(usable), 256):
            batch = usable[start:start + 256]
            targets[start:start + len(batch)] = _teacher_encode(teacher, batch, dim)
        initial = aligned_rows(lexicon, tokens, targets)
        del lexicon
        dev = dev_topics + dev_prose
        reference = project(_teacher_encode(teacher, dev, dim), projection)
        bags = _bags(tokenizer, dev)
        used = np.array(sorted({i for bag in bags for i in bag}), dtype=np.intp)
        positions = {i: j for j, i in enumerate(used)}
        local = [[positions[i] for i in bag] for bag in bags]

        def validate(epoch: int, table: np.ndarray) -> float:
            packed = dequantize(*quantize_int8(table[used]))
            pooled = np.zeros((len(dev), dim), dtype=np.float32)
            for j, bag in enumerate(local):
                if bag:
                    pooled[j] = packed[bag].mean(0)
            predictions = project(project(pooled, None), projection)
            cosine = np.einsum("ij,ij->i", predictions, reference)
            topic = float(cosine[:len(dev_topics)].mean())
            prose = float(cosine[len(dev_topics):].mean())
            score = (topic + prose) / 2
            history.append({"epoch": epoch, "topic": topic, "freeform": prose, "score": score})
            return score

        rows = fit_table(
            tokens, tokenizer.get_vocab_size(), targets, [examples[t] for t in usable],
            vecs, projection, initial_rows=initial, validate=validate, epochs=18,
        )
    finally:
        torch.set_num_threads(threads)
    return {
        "training_texts": len(usable),
        "freeform_texts_added": prose_count,
        "training_pairs": sum(len(examples[t]) for t in usable),
        "training_books": len({i for t in usable for i in examples[t]}),
        "dev_topics": len(dev_topics),
        "dev_freeform": len(dev_prose),
        "dev_cosines": history,
        "selected_epoch": max(history, key=lambda record: record["score"])["epoch"],
        "judgements_sha256": identity["judgements"],
        "bytes_int8": save_table(tokenizer, rows, out, identity),
    }
