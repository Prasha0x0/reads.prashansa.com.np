import { readPca, readVec, readVecScale } from '../lib/artifacts.ts';
import { fetchVerified, loadManifest } from '../lib/manifest.ts';
import {
  encodeStatic, projectQuery, rankRows,
  type Projection, type RowPart, type StaticEncoder,
} from '../lib/static-encoder.ts';
import type { FileRecord, Manifest, Version } from '../lib/types.ts';

interface Metadata {
  vocab: number;
  dim: number;
  normalize: boolean;
  files: { tokenizer: string; emb: string; scale: string; weights?: string };
}

/** The shared mood space: its encoder, its projection and its item rows. */
interface MoodSearch {
  built: string;
  encoder: StaticEncoder;
  projection?: Projection;
  parts: RowPart[];
  scales: Float32Array;
}

type Loaded =
  | { kind: 'mood'; search: MoodSearch }
  | { kind: 'version'; encoder: StaticEncoder };

const decoder = new TextDecoder('utf-8', { fatal: true });

function checkTable(buffer: ArrayBuffer, kind: number, rows: number, cols: number) {
  const dtype = kind === 10 ? 1 : 2;
  const bytes = kind === 10 ? 1 : 2;
  if (buffer.byteLength !== 32 + rows * cols * bytes) {
    throw new Error('Wrong query table length.');
  }
  const view = new DataView(buffer);
  if (decoder.decode(new Uint8Array(buffer, 0, 8)) !== 'PUSTAK01' ||
      view.getUint16(8, true) !== kind || view.getUint16(10, true) !== dtype ||
      view.getUint32(12, true) !== rows || view.getUint32(16, true) !== cols ||
      new Uint8Array(buffer, 20, 12).some(byte => byte !== 0)) {
    throw new Error('Wrong query table header.');
  }
  return view;
}

function floatColumn(buffer: ArrayBuffer, kind: number, rows: number): Float32Array {
  const view = checkTable(buffer, kind, rows, 1);
  const values = new Float32Array(rows);
  for (let i = 0; i < rows; i++) {
    const bits = view.getUint16(32 + 2 * i, true);
    const exponent = (bits >> 10) & 31;
    const fraction = bits & 1023;
    if (exponent === 31) throw new Error('Non-finite value in query table.');
    const magnitude = exponent === 0
      ? fraction * 2 ** -24
      : (1024 + fraction) * 2 ** (exponent - 25);
    values[i] = bits & 32768 ? -magnitude : magnitude;
  }
  return values;
}

/** Load a static encoder from a `query` group whose files are all under `prefix`. */
async function loadEncoder(group: FileRecord[] | undefined, prefix: string): Promise<StaticEncoder> {
  const record = group?.find(file =>
    file.path.startsWith(prefix) && /^query\.[a-f0-9]{10}\.json$/.test(file.path.slice(prefix.length))
  );
  if (!record || !group) throw new Error('This version has no mood search files.');
  const meta: Metadata = JSON.parse(decoder.decode(await fetchVerified(record)));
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
  const [json, emb, scale, weights] = await Promise.all([
    sibling(meta.files.tokenizer), sibling(meta.files.emb), sibling(meta.files.scale),
    meta.files.weights === undefined ? undefined : sibling(meta.files.weights),
  ]);
  checkTable(emb, 10, meta.vocab, meta.dim);
  return {
    tokenizer: JSON.parse(decoder.decode(json)),
    emb: new Int8Array(emb, 32),
    scale: floatColumn(scale, 11, meta.vocab),
    weights: weights && floatColumn(weights, 12, meta.vocab),
    dim: meta.dim,
    normalize: meta.normalize,
  };
}

/** Load the shared mood group: encoder, optional PCA, item rows and their scales. */
async function loadMood(manifest: Manifest): Promise<MoodSearch> {
  const mood = manifest.mood!;
  const n = manifest.catalogue.n;
  const one = (group: string) => {
    const records = mood.files[group];
    if (!records || records.length !== 1) throw new Error('Missing mood search files.');
    return records[0];
  };
  const records = [...(mood.files.moodvec ?? [])].sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  if (!records.length) throw new Error('Missing mood search files.');
  const [encoder, pca, scaleBuffer, rowBuffers] = await Promise.all([
    loadEncoder(mood.files.query, 'shared/query/'),
    mood.pca_dims > 0 ? fetchVerified(one('moodpca')) : undefined,
    fetchVerified(one('moodscale')),
    Promise.all(records.map(record => fetchVerified(record))),
  ]);
  let projection: Projection | undefined;
  if (pca) {
    const { rows, cols, components, mean } = readPca(pca);
    if (rows !== mood.pca_dims || rows !== mood.dim || cols !== encoder.dim) {
      throw new Error('The mood projection does not match its encoder.');
    }
    projection = { dims: rows, mean, components };
  } else if (mood.dim !== encoder.dim) {
    throw new Error('The mood rows do not match their encoder.');
  }
  const scales = readVecScale(scaleBuffer);
  if (scales.length !== n) throw new Error('Wrong number of mood row scales.');
  let next = 0;
  const parts = rowBuffers.map((buffer, i) => {
    const { rows, cols, values } = readVec(buffer);
    if (cols !== mood.dim || records[i].start !== next || records[i].rows !== rows) {
      throw new Error('Wrong mood row table.');
    }
    next += rows;
    return { start: records[i].start!, rows, values };
  });
  if (next !== n) throw new Error('The mood rows do not cover the catalogue.');
  return { built: manifest.built, encoder, projection, parts, scales };
}

let current: { key: string; model: Promise<Loaded> } | undefined;

function load(manifest: Manifest, version: Version) {
  // The mood space is the same for both versions. Older releases have one encoder per version.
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

self.addEventListener('message', async ({ data }: MessageEvent) => {
  if (data?.type !== 'encode') return;
  try {
    const { version, text } = data;
    const k = data.k ?? 20;
    const exclude: unknown = data.exclude ?? [];
    if ((version !== 'open' && version !== 'goodreads') || typeof text !== 'string' ||
        !Number.isSafeInteger(k) || k < 1 || k > 1000 || !Array.isArray(exclude) ||
        !exclude.every(id => Number.isSafeInteger(id))) {
      throw new Error('Invalid mood search request.');
    }
    const loaded = await load(await loadManifest(), version);
    if (loaded.kind === 'version') {
      const vector = encodeStatic(loaded.encoder, text);
      self.postMessage({ type: 'vector', vector }, { transfer: [vector.buffer] });
      return;
    }
    const { search } = loaded;
    const vector = projectQuery(encodeStatic(search.encoder, text), search.projection);
    const empty = !vector.some(value => value !== 0);
    const picks = empty ? [] : rankRows(vector, search.parts, search.scales, k, new Set(exclude))
      .map(({ id, score }) => ({ id, score, reasons: [] }));
    self.postMessage({ type: 'picks', picks, empty, built: search.built });
  } catch (error) {
    self.postMessage({ type: 'error', what: error instanceof Error ? error.message : 'Mood search failed.' });
  }
});
