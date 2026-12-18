import { Tokenizer } from '@huggingface/tokenizers';
import { readQueryTable } from './artifacts.ts';

export interface TransformerMeta {
  encoder_kind: 't1';
  vocab: number;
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

type Row = Float32Array;
type Sequence = Row[];
interface Matrix {
  values: Int8Array;
  scales: Row;
  cols: number;
}

interface Layer {
  attnNorm?: Row;
  qkv: Matrix;
  out: Matrix;
  mlpNorm: Row;
  wi: Matrix;
  wo: Matrix;
}

export interface Transformer {
  dim: number;
  encode(text: string): Row;
}

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function norm(x: Row, gain: Row, eps: number): Row {
  let sum = 0;
  for (let j = 0; j < x.length; j++) sum += x[j];
  const mean = sum / x.length;
  let variance = 0;
  for (let j = 0; j < x.length; j++) variance += (x[j] - mean) ** 2;
  const inv = 1 / Math.sqrt(variance / x.length + eps);
  return x.map((value, j) => (value - mean) * inv * gain[j]);
}

function linear(x: Row, matrix: Matrix): Row {
  const { values, scales, cols } = matrix;
  const y = new Float32Array(scales.length);
  let offset = 0;
  for (let i = 0; i < y.length; i++) {
    let sum = 0;
    for (let j = 0; j < cols; j++) sum += values[offset + j] * x[j];
    y[i] = sum * scales[i];
    offset += cols;
  }
  return y;
}

// Abramowitz and Stegun 7.1.26, evaluated at |x| / sqrt(2).
function gelu(x: number) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) * Math.SQRT1_2);
  const p = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t -
    0.284496736) * t + 0.254829592) * t;
  const tail = 0.5 * p * Math.exp(-0.5 * x * x);
  return x * (x < 0 ? tail : 1 - tail);
}

function residual(x: Row, delta: Row) {
  for (let j = 0; j < x.length; j++) x[j] += delta[j];
}

function attend(qkv: Sequence, heads: number, d: number, cos: Row, sin: Row): Sequence {
  const n = qkv.length;
  const width = d / heads;
  const half = width / 2;
  for (let t = 0; t < n; t++) {
    const row = qkv[t];
    for (let start = 0; start < 2 * d; start += width) {
      for (let j = 0; j < half; j++) {
        const a = row[start + j], b = row[start + half + j];
        const c = cos[t * half + j], s = sin[t * half + j];
        row[start + j] = a * c - b * s;
        row[start + half + j] = b * c + a * s;
      }
    }
  }
  const factor = 1 / Math.sqrt(width);
  const scores = new Float32Array(n);
  return qkv.map(query => {
    const out = new Float32Array(d);
    for (let start = 0; start < d; start += width) {
      let largest = -Infinity;
      for (let t = 0; t < n; t++) {
        let dot = 0;
        const key = qkv[t];
        for (let j = 0; j < width; j++) dot += query[start + j] * key[d + start + j];
        scores[t] = dot * factor;
        largest = Math.max(largest, scores[t]);
      }
      let total = 0;
      for (let t = 0; t < n; t++) total += scores[t] = Math.exp(scores[t] - largest);
      for (let j = 0; j < width; j++) {
        let sum = 0;
        for (let t = 0; t < n; t++) sum += scores[t] * qkv[t][2 * d + start + j];
        out[start + j] = sum / total;
      }
    }
    return out;
  });
}

export async function loadTransformer(
  meta: TransformerMeta, read: (name: string) => Promise<ArrayBuffer>,
): Promise<Transformer> {
  const { dim: d, intermediate: h, vocab, heads, eps } = meta;
  check(meta.encoder_kind === 't1' && meta.pooling === 'mean' && meta.normalize === true &&
    meta.max_length === 64 && typeof meta.first_attn_norm === 'boolean' &&
    [d, h, heads, meta.layers, vocab].every(x => Number.isSafeInteger(x) && x > 0) &&
    d % (2 * heads) === 0 && vocab <= 40000 && Number.isFinite(eps) && eps > 0 &&
    Number.isFinite(meta.rope_theta) && meta.rope_theta > 0, 'Invalid T1 architecture');
  const validId = (id: number) => Number.isInteger(id) && id >= 0 && id < vocab;
  check([meta.cls_id, meta.sep_id, meta.pad_id].every(validId) &&
    (meta.unk_id === null || validId(meta.unk_id)), 'Invalid T1 token ids');

  async function table(role: string, kind: 'emb' | 'scale' | 'weights', rows: number, cols: number) {
    const data = readQueryTable(await read(meta.files[role]), kind);
    check(data.rows === rows && data.cols === cols, `Invalid T1 ${role} shape`);
    return data.values;
  }
  const entries = meta.layers * (4 * d * d + 3 * d * h);
  const rowCount = meta.layers * (5 * d + 2 * h);
  const gainCount = (2 + 2 * meta.layers - Number(!meta.first_attn_norm)) * d;
  const [json, emb, scales, dense, denseScales, gains] = await Promise.all([
    read(meta.files.tokenizer),
    table('emb', 'emb', vocab, d), table('scale', 'scale', vocab, 1),
    table('dense', 'emb', entries / d, d), table('dense-scale', 'scale', rowCount, 1),
    table('norm', 'weights', gainCount, 1),
  ]);
  const tokenizer = new Tokenizer(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json)), {});
  check(emb instanceof Int8Array && dense instanceof Int8Array &&
    gains instanceof Float32Array && scales instanceof Float32Array &&
    denseScales instanceof Float32Array, 'Invalid T1 array types');

  let valueOffset = 0, scaleOffset = 0, gainOffset = 0;
  function gain() {
    const start = gainOffset;
    gainOffset += d;
    return (gains as Row).subarray(start, gainOffset);
  }
  function matrix(rows: number, cols: number): Matrix {
    const values = (dense as Int8Array).subarray(valueOffset, valueOffset + rows * cols);
    const scales = (denseScales as Row).subarray(scaleOffset, scaleOffset + rows);
    valueOffset += rows * cols;
    scaleOffset += rows;
    return { values, scales, cols };
  }
  const embeddingGain = gain();
  const layers: Layer[] = Array.from({ length: meta.layers }, (_, i) => ({
    attnNorm: i || meta.first_attn_norm ? gain() : undefined,
    qkv: matrix(3 * d, d), out: matrix(d, d),
    mlpNorm: gain(), wi: matrix(2 * h, d), wo: matrix(d, h),
  }));
  const finalGain = gain();
  const width = d / heads;
  const cos = new Float32Array(meta.max_length * width / 2);
  const sin = new Float32Array(cos.length);
  for (let t = 0; t < meta.max_length; t++) {
    for (let j = 0; j < width / 2; j++) {
      const angle = t * meta.rope_theta ** (-2 * j / width);
      cos[t * width / 2 + j] = Math.cos(angle);
      sin[t * width / 2 + j] = Math.sin(angle);
    }
  }

  function encode(text: string) {
    const raw = tokenizer.encode(text, { add_special_tokens: false }).ids;
    const ids = [meta.cls_id, ...Array.from(raw.slice(0, meta.max_length - 2)), meta.sep_id];
    const x = ids.map(token => {
      const id = token ?? meta.unk_id;
      check(id !== null && validId(id), 'Token outside T1 embedding table');
      const row = new Float32Array(d);
      for (let j = 0; j < d; j++) row[j] = emb[id * d + j] * scales[id];
      return norm(row, embeddingGain, eps);
    });
    for (const layer of layers) {
      const qkv = x.map(row =>
        linear(layer.attnNorm ? norm(row, layer.attnNorm, eps) : row, layer.qkv));
      const attention = attend(qkv, heads, d, cos, sin);
      for (let t = 0; t < x.length; t++) {
        residual(x[t], linear(attention[t], layer.out));
        const hidden = linear(norm(x[t], layer.mlpNorm, eps), layer.wi);
        for (let j = 0; j < h; j++) hidden[j] = gelu(hidden[j]) * hidden[j + h];
        residual(x[t], linear(hidden.subarray(0, h), layer.wo));
      }
    }
    const pooled = new Float32Array(d);
    for (const row of x) residual(pooled, norm(row, finalGain, eps));
    let squared = 0;
    for (let j = 0; j < d; j++) {
      pooled[j] /= x.length;
      squared += pooled[j] * pooled[j];
    }
    const length = Math.max(1e-12, Math.sqrt(squared));
    for (let j = 0; j < d; j++) pooled[j] /= length;
    return pooled;
  }
  return { dim: d, encode };
}
