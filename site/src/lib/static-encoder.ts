import { Tokenizer } from '@huggingface/tokenizers';

export interface TokenizerDocument {
  model: {
    unk_id?: number;
    unk_token?: string;
    vocab: Record<string, number> | [string, number][];
  };
  added_tokens?: { id: number; content: string }[];
}

export interface StaticEncoder {
  tokenizer: TokenizerDocument;
  dim: number;
  emb: Int8Array;
  scale: Float32Array;
  weights?: Float32Array;
  normalize: boolean;
}

const tokenizers = new WeakMap<TokenizerDocument, Tokenizer>();

function contentIds(json: TokenizerDocument, text: string, limit: number) {
  let tokenizer = tokenizers.get(json);
  if (!tokenizer) {
    tokenizer = new Tokenizer(json as ConstructorParameters<typeof Tokenizer>[0], {});
    tokenizers.set(json, tokenizer);
  }
  const { ids } = tokenizer.encode(text, { add_special_tokens: false });
  if (ids.length > limit) return null;
  const model = json.model;
  let unknown = model.unk_id;
  if (unknown === undefined && typeof model.unk_token === 'string') {
    const added = json.added_tokens?.find(token => token.content === model.unk_token);
    unknown = added?.id ?? (Array.isArray(model.vocab)
      ? model.vocab.findIndex(([token]) => token === model.unk_token)
      : model.vocab[model.unk_token]);
  }
  // @huggingface/tokenizers 0.2.0 gives null for a word that has no vocabulary entry.
  return Array.from(ids as (number | null | undefined)[])
    .filter((id): id is number => id != null && id !== unknown);
}

export function tokenize(json: TokenizerDocument, text: string): number[] {
  return contentIds(json, text, Infinity)!;
}

export function encodeStatic(model: StaticEncoder, text: string): Float32Array<ArrayBuffer>;
export function encodeStatic(model: StaticEncoder, text: string, limit: number): Float32Array<ArrayBuffer> | null;
export function encodeStatic(model: StaticEncoder, text: string, limit = Infinity) {
  const ids = contentIds(model.tokenizer, text, limit);
  if (!ids) return null;
  const vector = new Float32Array(model.dim);
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 0 || id >= model.scale.length) {
      throw new Error('Token outside the query table.');
    }
    const factor = model.scale[id] * (model.weights?.[id] ?? 1);
    const offset = id * model.dim;
    for (let j = 0; j < model.dim; j++) {
      vector[j] += model.emb[offset + j] * factor;
    }
  }
  if (!ids.length) return vector;

  let squared = 0;
  for (let j = 0; j < vector.length; j++) {
    vector[j] /= ids.length;
    squared += vector[j] * vector[j];
  }
  if (model.normalize && squared > 0) {
    const length = Math.sqrt(squared);
    for (let j = 0; j < vector.length; j++) vector[j] /= length;
  }
  return vector;
}

/** PCA of the mood space: `dims` component rows of the encoder width, and the mean. */
export interface Projection {
  dims: number;
  mean: Float32Array;
  components: Float32Array;
}

/**
 * Subtract the mean, multiply by the components and L2-normalise. Without a projection,
 * only normalise. A zero vector stays zero, so an all-unknown query matches nothing.
 */
export function projectQuery(vector: Float32Array, projection?: Projection): Float32Array {
  const width = vector.length;
  if (projection && (projection.mean.length !== width ||
      projection.components.length !== projection.dims * width)) {
    throw new Error('The mood projection does not match the query width.');
  }
  const out = new Float32Array(projection ? projection.dims : width);
  if (!vector.some(value => value !== 0)) return out;
  if (projection) {
    for (let i = 0; i < projection.dims; i++) {
      const offset = i * width;
      let sum = 0;
      for (let j = 0; j < width; j++) {
        sum += (vector[j] - projection.mean[j]) * projection.components[offset + j];
      }
      out[i] = sum;
    }
  } else {
    out.set(vector);
  }
  let squared = 0;
  for (let j = 0; j < out.length; j++) squared += out[j] * out[j];
  if (squared > 0) {
    const length = Math.sqrt(squared);
    for (let j = 0; j < out.length; j++) out[j] /= length;
  }
  return out;
}

/** Consecutive int8 item rows that start at catalogue id `start`. */
export interface RowPart {
  start: number;
  rows: number;
  values: Int8Array;
}

/**
 * Score each row as its int8 coordinates times its scale, dot the query. Return the `k`
 * best ids in descending score order. Lower ids win ties. Skip the excluded ids.
 */
export function rankRows(
  query: Float32Array, parts: RowPart[], scales: Float32Array, k: number,
  exclude: ReadonlySet<number> = new Set(),
): { id: number; score: number }[] {
  const dim = query.length;
  const best: { id: number; score: number }[] = [];
  if (k < 1) return best;
  for (const part of parts) {
    if (part.values.length !== part.rows * dim || part.start + part.rows > scales.length) {
      throw new Error('The mood rows do not match the query width.');
    }
    for (let row = 0; row < part.rows; row++) {
      const id = part.start + row;
      if (exclude.has(id)) continue;
      const offset = row * dim;
      let dot = 0;
      for (let j = 0; j < dim; j++) dot += part.values[offset + j] * query[j];
      const score = dot * scales[id];
      if (best.length === k && !(score > best[k - 1].score)) continue;
      let at = best.length;
      while (at > 0 && best[at - 1].score < score) at--;
      best.splice(at, 0, { id, score });
      if (best.length > k) best.pop();
    }
  }
  return best;
}
