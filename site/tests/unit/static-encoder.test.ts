import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeStatic, type StaticEncoder } from '../../src/lib/static-encoder.ts';

const tokenizer = {
  version: '1.0',
  truncation: null,
  padding: null,
  normalizer: null,
  pre_tokenizer: { type: 'Whitespace' },
  decoder: null,
  added_tokens: [
    { id: 3, content: '[CLS]', single_word: false, lstrip: false, rstrip: false, normalized: false, special: true },
  ],
  post_processor: {
    type: 'TemplateProcessing',
    single: [{ SpecialToken: { id: '[CLS]', type_id: 0 } }, { Sequence: { id: 'A', type_id: 0 } }],
    pair: [{ Sequence: { id: 'A', type_id: 0 } }, { Sequence: { id: 'B', type_id: 1 } }],
    special_tokens: { '[CLS]': { id: '[CLS]', ids: [3], tokens: ['[CLS]'] } },
  },
  model: {
    type: 'WordLevel',
    vocab: { slow: 0, '[UNK]': 1, mystery: 2, '[CLS]': 3, mountains: 4 },
    unk_token: '[UNK]',
  },
};

const model: StaticEncoder = {
  tokenizer, dim: 2, normalize: true,
  emb: Int8Array.from([8, -2, 100, 100, 0, 4, 90, 90, -4, 6]),
  scale: Float32Array.from([0.5, 1, 0.25, 1, 0.5]),
  weights: Float32Array.from([2, 1, 0.5, 1, 1]),
};

function close(actual: Float32Array, expected: number[]) {
  assert.equal(actual.length, expected.length);
  expected.forEach((value, i) => assert.ok(Math.abs(actual[i] - value) <= 1e-4,
    `Coordinate ${i}: expected ${value}, received ${actual[i]}`));
}

test('query_encoder_matches_python_golden', () => {
  const text = 'a slow mystery in the mountains';
  // Only slow, mystery and mountains have rows in this sentence.
  const x = (8 * 0.5 * 2 + 0 - 4 * 0.5) / 3;
  const y = (-2 * 0.5 * 2 + 4 * 0.25 * 0.5 + 6 * 0.5) / 3;
  close(encodeStatic({ ...model, normalize: false }, text), [x, y]);
  close(encodeStatic(model, text), [x / Math.hypot(x, y), y / Math.hypot(x, y)]);
});

test('keeps repeated tokens and accepts a table without weights', () => {
  close(encodeStatic({ ...model, normalize: false, weights: undefined }, 'slow slow mystery'),
    [8 / 3, -1 / 3]);
});

test('an empty or all-unknown query gives a zero vector', () => {
  close(encodeStatic(model, ''), [0, 0]);
  close(encodeStatic(model, 'unknown words'), [0, 0]);
});
