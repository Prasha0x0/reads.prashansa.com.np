import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTransformer } from '../../src/lib/tiny-transformer.ts';

function fixture() {
  const vocab = { '[UNK]': 0, '[CLS]': 1, '[SEP]': 2, '[PAD]': 3, rain: 4 };
  const tokenizer = {
    version: '1.0', padding: null, truncation: null, normalizer: null,
    added_tokens: ['[UNK]', '[CLS]', '[SEP]', '[PAD]'].map(content => ({
      id: vocab[content], content, single_word: false, lstrip: false, rstrip: false,
      normalized: false, special: true,
    })),
    pre_tokenizer: { type: 'Whitespace' },
    post_processor: {
      type: 'TemplateProcessing',
      single: [
        { SpecialToken: { id: '[CLS]', type_id: 0 } },
        { Sequence: { id: 'A', type_id: 0 } },
        { SpecialToken: { id: '[SEP]', type_id: 0 } },
      ],
      pair: [
        { SpecialToken: { id: '[CLS]', type_id: 0 } },
        { Sequence: { id: 'A', type_id: 0 } },
        { SpecialToken: { id: '[SEP]', type_id: 0 } },
        { Sequence: { id: 'B', type_id: 1 } },
        { SpecialToken: { id: '[SEP]', type_id: 1 } },
      ],
      special_tokens: {
        '[CLS]': { id: '[CLS]', ids: [vocab['[CLS]']], tokens: ['[CLS]'] },
        '[SEP]': { id: '[SEP]', ids: [vocab['[SEP]']], tokens: ['[SEP]'] },
      },
    },
    decoder: null,
    model: { type: 'WordLevel', vocab, unk_token: '[UNK]' },
  };
  const files = new Map([['tokenizer', new TextEncoder().encode(JSON.stringify(tokenizer)).buffer]]);
  function table(name, code, rows, cols, payload) {
    const bytes = new Uint8Array(32 + payload.byteLength);
    bytes.set(new TextEncoder().encode('PUSTAK01'));
    const view = new DataView(bytes.buffer);
    view.setUint16(8, code, true);
    view.setUint16(10, code === 10 ? 1 : 2, true);
    view.setUint32(12, rows, true);
    view.setUint32(16, cols, true);
    bytes.set(new Uint8Array(payload.buffer), 32);
    files.set(name, bytes.buffer);
  }
  let seed = 541;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 24) - 128;
  };
  const d = 4, h = 6;
  const rows = Int8Array.from({ length: 5 * d }, rand);
  table('emb', 10, 5, d, rows);
  const ones = length => new Uint16Array(length).fill(0x3c00);
  table('scale', 11, 5, 1, ones(5));
  const dense = Int8Array.from({ length: 4 * d * d + 3 * h * d }, rand);
  // Zero both output projections so the residual stream has a closed-form reference.
  dense.fill(0, 3 * d * d, 4 * d * d);
  dense.fill(0, 4 * d * d + 2 * h * d);
  table('dense', 10, dense.length / d, d, dense);
  table('dense-scale', 11, 5 * d + 2 * h, 1, ones(5 * d + 2 * h));
  table('norm', 12, 3 * d, 1, ones(3 * d));
  const meta = {
    encoder_kind: 't1', vocab: 5, dim: d, heads: 2, layers: 1, intermediate: h,
    eps: 1e-5, rope_theta: 160000, max_length: 64, normalize: true, pooling: 'mean',
    first_attn_norm: false, cls_id: vocab['[CLS]'], sep_id: vocab['[SEP]'],
    pad_id: vocab['[PAD]'], unk_id: vocab['[UNK]'],
    files: Object.fromEntries([...files.keys()].map(name => [name, name])),
  };
  return { meta, rows, files, read: async name => files.get(name) };
}

test('pools boundary tokens, keeps unknowns and truncates inside the pair', async () => {
  const { meta, read, rows } = fixture();
  const model = await loadTransformer(meta, read);
  function norm(row) {
    const mean = row.reduce((a, b) => a + b, 0) / row.length;
    const centered = row.map(x => x - mean);
    const variance = centered.reduce((v, x) => v + x * x, 0) / row.length;
    return centered.map(x => x / Math.sqrt(variance + meta.eps));
  }
  const previous = model.encode('rain');
  const snapshot = previous.slice();
  for (const [text, ids] of [
    ['rain '.repeat(70), [1, ...Array(62).fill(4), 2]],
    ['', [1, 2]], ['rain unseen rain', [1, 4, 0, 4, 2]],
  ]) {
    const sum = Array(meta.dim).fill(0);
    for (const id of ids) {
      const row = Array.from(rows.slice(id * meta.dim, (id + 1) * meta.dim));
      norm(norm(row)).forEach((x, j) => { sum[j] += x; });
    }
    const length = Math.hypot(...sum);
    const actual = model.encode(text);
    sum.forEach((x, j) => assert.ok(Math.abs(actual[j] - x / length) < 1e-5));
  }
  assert.deepEqual(previous, snapshot);
  assert.deepEqual(model.encode('rain'), snapshot);
});

test('rejects a dense table with the wrong wire type', async () => {
  const { meta, files, read } = fixture();
  new DataView(files.get('dense')).setUint16(8, 1, true);
  await assert.rejects(loadTransformer(meta, read), /kind/);
});
