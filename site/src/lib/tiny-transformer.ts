import { Tokenizer } from '@huggingface/tokenizers';
import { readQueryTable } from './artifacts.ts';

export interface TransformerMeta {
  encoder_kind: 't1';
  vocab: number;
  emb_shard_rows?: number;
  dim: number;
  heads: number;
  layers: number;
  intermediate: number;
  eps: number;
  rope_theta: number;
  max_length: number;
  pooling: 'mean';
  normalize: true;
  first_attn_norm: boolean;
  cls_id: number;
  sep_id: number;
  pad_id: number;
  unk_id: number | null;
  files: Record<string, string>;
}

type Floats = Float32Array;

interface Layer {
  attnNorm?: Floats;
  qkv: Floats;
  out: Floats;
  mlpNorm: Floats;
  wi: Floats;
  wo: Floats;
}

export interface Transformer {
  dim: number;
  encode(text: string): Float32Array<ArrayBuffer>;
}

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function expand(
  q: Int8Array, offset: number, scales: Floats, first: number, rows: number, cols: number,
  values: Floats = new Float32Array(rows * cols),
) {
  let pos = 0;
  for (let r = 0; r < rows; r++) {
    const scale = scales[first + r];
    const end = pos + cols;
    for (; pos < end; pos++) values[pos] = q[offset + pos] * scale;
  }
  return values;
}

function normalizeRows(input: Floats, output: Floats, n: number, gain: Floats, eps: number) {
  const d = gain.length;
  for (let t = 0; t < n; t++) {
    const base = t * d;
    let sum = 0;
    for (let j = 0; j < d; j++) sum += input[base + j];
    const mean = sum / d;
    let variance = 0;
    for (let j = 0; j < d; j++) {
      const value = input[base + j] - mean;
      variance += value * value;
    }
    const inv = 1 / Math.sqrt(variance / d + eps);
    for (let j = 0; j < d; j++) output[base + j] = (input[base + j] - mean) * inv * gain[j];
  }
}

// Compute four token outputs per weight load. The tail also handles very short queries.
function linear(
  input: Floats, weights: Floats, output: Floats, n: number, cols: number, rows: number,
) {
  let t = 0;
  for (; t + 4 <= n; t += 4) {
    const x0 = t * cols, x1 = x0 + cols, x2 = x1 + cols, x3 = x2 + cols;
    const y0 = t * rows, y1 = y0 + rows, y2 = y1 + rows, y3 = y2 + rows;
    for (let r = 0; r < rows; r++) {
      const base = r * cols;
      let a = 0, b = 0, c = 0, e = 0;
      for (let j = 0; j < cols; j++) {
        const w = weights[base + j];
        a += w * input[x0 + j];
        b += w * input[x1 + j];
        c += w * input[x2 + j];
        e += w * input[x3 + j];
      }
      output[y0 + r] = a;
      output[y1 + r] = b;
      output[y2 + r] = c;
      output[y3 + r] = e;
    }
  }
  for (; t < n; t++) {
    const x = t * cols, y = t * rows;
    for (let r = 0; r < rows; r++) {
      const base = r * cols;
      let sum = 0;
      for (let j = 0; j < cols; j++) sum += input[x + j] * weights[base + j];
      output[y + r] = sum;
    }
  }
}

function gelu(x: number) {
  // Abramowitz and Stegun 7.1.26 evaluated at |x| / sqrt(2).
  const t = 1 / (1 + 0.3275911 * Math.abs(x) * Math.SQRT1_2);
  const p = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t -
    0.284496736) * t + 0.254829592) * t;
  const tail = 0.5 * p * Math.exp(-0.5 * x * x);
  return x * (x < 0 ? tail : 1 - tail);
}

function attend(
  qkv: Floats, output: Floats, scores: Floats, n: number, heads: number, d: number,
  cos: Floats, sin: Floats,
) {
  const width = d / heads, half = width / 2, stride = 3 * d;
  for (let t = 0; t < n; t++) {
    const base = t * stride;
    for (let start = base; start < base + 2 * d; start += width) {
      for (let j = 0; j < half; j++) {
        const a = qkv[start + j], b = qkv[start + j + half];
        const c = cos[t * half + j], s = sin[t * half + j];
        qkv[start + j] = a * c - b * s;
        qkv[start + j + half] = b * c + a * s;
      }
    }
  }
  const factor = 1 / Math.sqrt(width);
  for (let t = 0; t < n; t++) {
    for (let head = 0; head < d; head += width) {
      const q = t * stride + head;
      let largest = -Infinity;
      for (let u = 0; u < n; u++) {
        const k = u * stride + d + head;
        let dot = 0;
        for (let j = 0; j < width; j++) dot += qkv[q + j] * qkv[k + j];
        scores[u] = dot * factor;
        largest = Math.max(largest, scores[u]);
      }
      let total = 0;
      for (let u = 0; u < n; u++) total += scores[u] = Math.exp(scores[u] - largest);
      for (let j = 0; j < width; j++) {
        let sum = 0;
        for (let u = 0; u < n; u++) sum += scores[u] * qkv[u * stride + 2 * d + head + j];
        output[t * d + head + j] = sum / total;
      }
    }
  }
}

interface Weights {
  embedding: Floats;
  embeddingGain: Floats;
  layers: Layer[];
  finalGain: Floats;
}

// Keep packed download buffers outside the closure that owns the loaded encoder.
async function readWeights(meta: TransformerMeta, read: (name: string) => Promise<ArrayBuffer>) {
  const { dim: d, intermediate: h, vocab } = meta;
  async function table(role: string, kind: 'emb' | 'scale' | 'weights', rows: number, cols: number) {
    const data = readQueryTable(await read(meta.files[role]), kind);
    check(data.rows === rows && data.cols === cols, `Invalid T1 ${role} shape`);
    return data.values;
  }
  const partRows = meta.emb_shard_rows ?? vocab;
  check(Number.isSafeInteger(partRows) && partRows >= 1 && partRows <= vocab,
    'Invalid T1 embedding shard size');
  const parts: ReturnType<typeof table>[] = [];
  for (let start = 0; start < vocab; start += partRows) {
    const key: string = start === 0 ? 'emb' : `emb-${parts.length}`;
    check(typeof meta.files[key] === 'string', 'Missing T1 embedding table');
    parts.push(table(key, 'emb', Math.min(partRows, vocab - start), d));
  }
  const [emb, scale, dense, scales, gains] = await Promise.all([
    Promise.all(parts),
    table('scale', 'scale', vocab, 1),
    table('dense', 'emb', meta.layers * (4 * d + 3 * h), d),
    table('dense-scale', 'scale', meta.layers * (5 * d + 2 * h), 1),
    table('norm', 'weights', (2 * meta.layers + 1 + Number(meta.first_attn_norm)) * d, 1),
  ]);
  check(dense instanceof Int8Array && scale instanceof Float32Array &&
    scales instanceof Float32Array && gains instanceof Float32Array, 'Invalid T1 table types');
  let valueOffset = 0, scaleOffset = 0, gainOffset = 0;
  function gain() {
    const start = gainOffset;
    gainOffset += d;
    return (gains as Floats).subarray(start, gainOffset);
  }
  function matrix(rows: number, cols: number) {
    const result = expand(dense as Int8Array, valueOffset, scales as Floats, scaleOffset, rows, cols);
    valueOffset += rows * cols;
    scaleOffset += rows;
    return result;
  }
  const embedding = new Float32Array(vocab * d);
  for (const [index, part] of emb.entries()) {
    check(part instanceof Int8Array, 'Invalid T1 embedding table type');
    const start = index * partRows;
    const rows = Math.min(partRows, vocab - start);
    expand(part, 0, scale, start, rows, d, embedding.subarray(start * d, (start + rows) * d));
  }
  const embeddingGain = gain();
  const layers = Array.from({ length: meta.layers }, (_, i) => ({
    attnNorm: i || meta.first_attn_norm ? gain() : undefined,
    qkv: matrix(3 * d, d), out: matrix(d, d),
    mlpNorm: gain(), wi: matrix(2 * h, d), wo: matrix(d, h),
  }));
  return { embedding, embeddingGain, layers, finalGain: gain() };
}

function readTokenizer(bytes: ArrayBuffer, meta: TransformerMeta): (text: string) => ArrayLike<number> {
  const spec = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const tokenizer = new Tokenizer(spec, {});
  const tokenize = (text: string) => tokenizer.encode(text, { add_special_tokens: true });

  if (spec.model.type !== 'WordLevel') return text => tokenize(text).ids;

  // WordLevel assigns one vocabulary row per token and uses its configured UNK for misses.
  const rows = new Map(Object.entries<number>(spec.model.vocab));
  for (const { content, id } of spec.added_tokens ?? []) rows.set(content, id);
  for (const id of rows.values()) {
    check(Number.isInteger(id) && id >= 0 && id < meta.vocab, 'Invalid T1 WordLevel vocabulary');
  }
  const unknown = rows.get(spec.model.unk_token);
  check(unknown !== undefined && (meta.unk_id === null || unknown === meta.unk_id),
    'Invalid T1 WordLevel unknown token');
  return text => Array.from(tokenize(text).tokens, token => rows.get(token) ?? unknown);
}

function encoder(
  meta: TransformerMeta, tokenize: (text: string) => ArrayLike<number>, weights: Weights,
): Transformer {
  const { dim: d, intermediate: h, max_length: max, heads, eps } = meta;
  const width = d / heads;
  const cos = new Float32Array(max * width / 2), sin = new Float32Array(cos.length);
  for (let t = 0; t < max; t++) {
    for (let j = 0; j < width / 2; j++) {
      const angle = t * meta.rope_theta ** (-2 * j / width);
      cos[t * width / 2 + j] = Math.cos(angle);
      sin[t * width / 2 + j] = Math.sin(angle);
    }
  }
  const x = new Float32Array(max * d);
  const work = new Float32Array(max * d);
  const context = new Float32Array(max * d);
  const wide = new Float32Array(max * Math.max(3 * d, 2 * h));
  const scores = new Float32Array(max);

  function encode(text: string) {
    const ids = tokenize(text);
    check(ids.length >= 2 && ids[0] === meta.cls_id && ids[ids.length - 1] === meta.sep_id,
      'Invalid T1 tokenizer boundaries');
    const n = Math.min(ids.length, max);
    for (let t = 0; t < n; t++) {
      // Right truncation removes content before the final post-processor token.
      const id = ids[t === n - 1 ? ids.length - 1 : t];
      check(Number.isInteger(id) && id >= 0 && id < meta.vocab, 'Token outside T1 embedding table');
      const from = id * d, to = t * d;
      for (let j = 0; j < d; j++) x[to + j] = weights.embedding[from + j];
    }
    normalizeRows(x, x, n, weights.embeddingGain, eps);
    const size = n * d;
    for (const layer of weights.layers) {
      if (layer.attnNorm) normalizeRows(x, work, n, layer.attnNorm, eps);
      linear(layer.attnNorm ? work : x, layer.qkv, wide, n, d, 3 * d);
      attend(wide, context, scores, n, heads, d, cos, sin);
      linear(context, layer.out, work, n, d, d);
      for (let j = 0; j < size; j++) x[j] += work[j];
      normalizeRows(x, work, n, layer.mlpNorm, eps);
      linear(work, layer.wi, wide, n, d, 2 * h);
      // Compact activated rows in ascending order. The write cursor trails the read cursor.
      for (let t = 0; t < n; t++) {
        const to = t * h, from = 2 * to;
        for (let j = 0; j < h; j++) wide[to + j] = gelu(wide[from + j]) * wide[from + h + j];
      }
      linear(wide, layer.wo, work, n, h, d);
      for (let j = 0; j < size; j++) x[j] += work[j];
    }
    normalizeRows(x, work, n, weights.finalGain, eps);
    const pooled = new Float32Array(d);
    for (let t = 0; t < n; t++) {
      for (let j = 0; j < d; j++) pooled[j] += work[t * d + j];
    }
    let squared = 0;
    for (let j = 0; j < d; j++) {
      pooled[j] /= n;
      squared += pooled[j] * pooled[j];
    }
    const length = Math.max(1e-12, Math.sqrt(squared));
    for (let j = 0; j < d; j++) pooled[j] /= length;
    return pooled;
  }
  return { dim: d, encode };
}

export async function loadTransformer(
  meta: TransformerMeta, read: (name: string) => Promise<ArrayBuffer>,
): Promise<Transformer> {
  const { dim: d, intermediate: h, vocab, heads, eps } = meta;
  check(meta.encoder_kind === 't1' && meta.pooling === 'mean' && meta.normalize === true &&
    meta.max_length === 64 && typeof meta.first_attn_norm === 'boolean' &&
    [d, h, heads, meta.layers, vocab].every(x => Number.isSafeInteger(x) && x > 0) &&
    d % (2 * heads) === 0 && Number.isFinite(eps) && eps > 0 &&
    Number.isFinite(meta.rope_theta) && meta.rope_theta > 0, 'Invalid T1 architecture');
  const validId = (id: number) => Number.isInteger(id) && id >= 0 && id < vocab;
  check([meta.cls_id, meta.sep_id, meta.pad_id].every(validId) &&
    (meta.unk_id === null || validId(meta.unk_id)), 'Invalid T1 token ids');

  const [json, weights] = await Promise.all([read(meta.files.tokenizer), readWeights(meta, read)]);
  return encoder(meta, readTokenizer(json, meta), weights);
}
