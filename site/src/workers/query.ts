import { validSearch } from '../lib/search-input.ts';
import { readPca, readQueryTable, readVec, readVecScale } from '../lib/artifacts.ts';
import { subjectLabel } from '../lib/book-display.ts';
import { fetchVerified, loadManifest, ManifestChanged } from '../lib/manifest.ts';
import { encodeStatic, projectQuery, rankRows } from '../lib/static-encoder.ts';
import type { Projection, StaticEncoder } from '../lib/static-encoder.ts';
import { loadTransformer } from '../lib/tiny-transformer.ts';
import type { Transformer, TransformerMeta } from '../lib/tiny-transformer.ts';
import type { FileRecord, Manifest, Version } from '../lib/types.ts';

interface Metadata {
  encoder_kind?: 'static';
  vocab: number;
  dim: number;
  normalize: boolean;
  files: { tokenizer: string; emb: string; scale: string; weights?: string };
}

interface MoodSearch {
  built: string;
  encoder: Transformer;
  projection?: Projection;
  records: FileRecord[];
  scales: Float32Array;
  parts: Map<FileRecord, Promise<{ start: number; rows: number; values: Int8Array }>>;
}

type Loaded =
  | { kind: 'mood'; search: MoodSearch }
  | { kind: 'version'; encoder: Transformer };

const decoder = new TextDecoder('utf-8', { fatal: true });

async function loadEncoder(group: FileRecord[] | undefined, prefix: string): Promise<Transformer> {
  const record = group?.find(file =>
    file.path.startsWith(prefix) && /^query\.[a-f0-9]{10}\.json$/.test(file.path.slice(prefix.length))
  );
  if (!record || !group) throw new Error('This version has no mood search files.');
  const meta: Metadata | TransformerMeta = JSON.parse(decoder.decode(await fetchVerified(record)));
  if (!Number.isSafeInteger(meta.vocab) || meta.vocab <= 0 ||
      !Number.isSafeInteger(meta.dim) || meta.dim <= 0 ||
      typeof meta.normalize !== 'boolean' || !meta.files) {
    throw new Error('Invalid mood search metadata.');
  }

  async function sibling(name: string) {
    if (typeof name !== 'string' || !/^[\w.-]+$/.test(name)) {
      throw new Error('Invalid query file name.');
    }
    const siblingRecord = group!.find(file => file.path === prefix + name);
    if (!siblingRecord) throw new Error('Missing query file in manifest.');
    return fetchVerified(siblingRecord);
  }
  if (meta.encoder_kind === 't1') return loadTransformer(meta, sibling);

  async function table(role: 'emb' | 'scale' | 'weights', name: string) {
    const data = readQueryTable(await sibling(name), role);
    if (data.rows !== meta.vocab || data.cols !== (role === 'emb' ? meta.dim : 1)) {
      throw new Error('Wrong query table shape.');
    }
    return data.values;
  }
  const [json, emb, scale, weights] = await Promise.all([
    sibling(meta.files.tokenizer), table('emb', meta.files.emb), table('scale', meta.files.scale),
    meta.files.weights === undefined ? undefined : table('weights', meta.files.weights),
  ]);
  const model: StaticEncoder = {
    tokenizer: JSON.parse(decoder.decode(json)), emb: emb as Int8Array,
    scale: scale as Float32Array<ArrayBuffer>,
    weights: weights as Float32Array<ArrayBuffer> | undefined,
    dim: meta.dim, normalize: meta.normalize,
  };
  return {
    dim: meta.dim,
    encode: text => encodeStatic(model, text),
    encodeBatch: (texts, limit) => texts.map(text => encodeStatic(model, text, limit)),
  };
}

async function loadMood(manifest: Manifest): Promise<MoodSearch> {
  const mood = manifest.mood!;
  const [encoder, pca, scaleBuffer] = await Promise.all([
    loadEncoder(mood.files.query, 'shared/query/'),
    mood.pca_dims ? fetchVerified(mood.files.moodpca[0]) : undefined,
    fetchVerified(mood.files.moodscale[0]),
  ]);
  let projection: Projection | undefined;
  if (pca) {
    const { rows, cols, components, mean } = readPca(pca);
    if (rows !== mood.pca_dims || cols !== encoder.dim) {
      throw new Error('The mood projection does not match its encoder.');
    }
    projection = { dims: rows, mean, components };
  } else if (mood.dim !== encoder.dim) {
    throw new Error('The mood rows do not match their encoder.');
  }
  const scales = readVecScale(scaleBuffer);
  if (scales.length !== manifest.catalogue.n) throw new Error('Wrong number of mood row scales.');
  const records = [...mood.files.moodvec].sort((a, b) => a.start! - b.start!);
  return { built: manifest.built, encoder, projection, records, scales, parts: new Map() };
}

let current: { key: string; model: Promise<Loaded> } | undefined;

function load(manifest: Manifest, version: Version) {
  const key = `${manifest.mood ? 'mood' : version}@${manifest.built}`;
  if (current?.key !== key) {
    const model: Promise<Loaded> = manifest.mood
      ? loadMood(manifest).then(search => ({ kind: 'mood' as const, search }))
      : loadEncoder(manifest.versions[version]?.files.query, `${version}/query/`)
        .then(encoder => ({ kind: 'version' as const, encoder }));
    current = { key, model };
    void model.catch(() => {
      if (current?.model === model) current = undefined;
    });
  }
  return current!.model;
}

interface SubjectBook { id: number; subjects: string[] }

const subjectCaches = new WeakMap<Transformer, Map<string, Float32Array | null>>();
let active: number | undefined;
let query: { request: number; encoder: Transformer; unit: Float32Array } | undefined;

function unitVector(vector: Float32Array) {
  let squared = 0;
  for (const value of vector) squared += value * value;
  const norm = Math.sqrt(squared);
  return norm ? vector.map(value => value / norm) : new Float32Array(vector.length);
}

async function matchSubjects(request: number, books: SubjectBook[]) {
  if (active !== request || query?.request !== request || !query) return;
  const { encoder, unit } = query;
  let cache = subjectCaches.get(encoder);
  if (!cache) subjectCaches.set(encoder, cache = new Map());
  const page = books.slice(0, 12).map(({ id, subjects }) => ({
    id,
    candidates: subjects.slice(0, 8).map(text => ({ text, label: subjectLabel(text) }))
      .filter(candidate => candidate.label),
  }));

  // Retain the whole page locally even if inserting a later batch evicts a cache entry.
  const vectors = new Map<string, Float32Array | null>();
  const missing = new Set<string>();
  for (const { candidates } of page) {
    for (const { text } of candidates) {
      const cached = cache.get(text);
      if (cached === undefined) missing.add(text);
      else vectors.set(text, cached);
    }
  }
  const texts = [...missing];
  for (let start = 0; start < texts.length; start += 4) {
    if (start) {
      // Let the worker receive a cancellation or the next query between batches.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (active !== request) return;
    }
    const batch = texts.slice(start, start + 4);
    const encoded = encoder.encodeBatch(batch, 8);
    for (let i = 0; i < batch.length; i++) {
      const raw = encoded[i];
      const vector = raw && unitVector(raw);
      vectors.set(batch[i], vector);
      cache.set(batch[i], vector);
      if (cache.size > 1536) cache.delete(cache.keys().next().value!);
    }
  }
  const matches: { id: number; label: string }[] = [];
  for (const { id, candidates } of page) {
    let best = -Infinity;
    let label = '';
    for (const candidate of candidates) {
      const vector = vectors.get(candidate.text);
      if (!vector) continue;
      let cosine = 0;
      for (let i = 0; i < unit.length; i++) cosine += unit[i] * vector[i];
      if (cosine > best) {
        best = cosine;
        label = candidate.label;
      }
    }
    if (best >= 0.6) matches.push({ id, label });
  }
  self.postMessage({ type: 'matches', request, matches });
}

async function respond(version: Version, text: string, k: number, exclude: Set<number>, request: number) {
  const manifest = await loadManifest();
  if (active !== request) return;
  const loaded = await load(manifest, version);
  if (active !== request) return;
  const encoder = loaded.kind === 'version' ? loaded.encoder : loaded.search.encoder;
  const raw = encoder.encode(text);
  query = { request, encoder, unit: unitVector(raw) };
  if (loaded.kind === 'version') {
    self.postMessage({ type: 'vector', request, vector: raw }, { transfer: [raw.buffer] });
    return;
  }
  const { search } = loaded;
  const vector = projectQuery(raw, search.projection);
  const empty = !vector.some(value => value !== 0);
  let best: ReturnType<typeof rankRows> = [];
  if (!empty) {
    for (const record of search.records) {
      let pending = search.parts.get(record);
      if (!pending) {
        pending = fetchVerified(record).then(buffer => {
          const { rows, cols, values } = readVec(buffer);
          if (rows !== record.rows || cols !== vector.length) {
            throw new Error('Wrong mood row table.');
          }
          return { start: record.start!, rows, values };
        });
        search.parts.set(record, pending);
        pending.catch(() => search.parts.delete(record));
      }
      const part = await pending;
      if (active !== request) return;
      const local = rankRows(vector, [part], search.scales, k, exclude);
      best = best.concat(local).sort((a, b) => b.score - a.score || a.id - b.id).slice(0, k);
    }
  }
  const picks = best.map(({ id, score }) => ({ id, score, reasons: [] }));
  self.postMessage({ type: 'picks', request, picks, empty, built: search.built });
}

self.addEventListener('message', async ({ data }: MessageEvent) => {
  const request = data?.request;
  if (data?.type === 'cancel') {
    if (active === request) {
      active = undefined;
      query = undefined;
    }
    return;
  }
  if (data?.type === 'subjects') {
    await matchSubjects(request, data.books);
    return;
  }
  if (data?.type !== 'encode') return;
  active = request;
  query = undefined;
  try {
    const { version, text } = data;
    const k = data.k ?? 20;
    const exclude: unknown = data.exclude ?? [];
    if ((version !== 'open' && version !== 'goodreads') || typeof text !== 'string' || !validSearch(text) ||
        !Number.isSafeInteger(k) || k < 1 || k > 1000 || !Array.isArray(exclude) ||
        !exclude.every(id => Number.isSafeInteger(id))) {
      throw new Error('Invalid mood search request.');
    }
    const excludedIds = new Set<number>(exclude);
    try {
      await respond(version, text, k, excludedIds, request);
    } catch (error) {
      if (active !== request) return;
      if (!(error instanceof ManifestChanged)) throw error;
      await respond(version, text, k, excludedIds, request);
    }
  } catch (error) {
    if (active === request) self.postMessage({
      type: 'error', request, what: error instanceof Error ? error.message : 'Mood search failed.',
    });
  }
});
