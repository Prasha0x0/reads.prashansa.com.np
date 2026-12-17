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

export function tokenize(json: TokenizerDocument, text: string): number[] {
  let tokenizer = tokenizers.get(json);
  if (!tokenizer) {
    tokenizer = new Tokenizer(json as ConstructorParameters<typeof Tokenizer>[0], {});
    tokenizers.set(json, tokenizer);
  }
  const { ids } = tokenizer.encode(text, { add_special_tokens: false });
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

export function encodeStatic(model: StaticEncoder, text: string): Float32Array {
  const ids = tokenize(model.tokenizer, text);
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
