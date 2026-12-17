import { fetchVerified, loadManifest } from '../lib/manifest.ts';
import { encodeStatic, type StaticEncoder } from '../lib/static-encoder.ts';
import type { Version } from '../lib/types.ts';

interface Metadata {
  vocab: number;
  dim: number;
  normalize: boolean;
  files: { tokenizer: string; emb: string; scale: string; weights?: string };
}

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

async function loadEncoder(version: Version): Promise<StaticEncoder> {
  const manifest = await loadManifest();
  const group = manifest.versions[version]?.files.query;
  const prefix = `${version}/query/`;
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

let current: { version: Version; model: Promise<StaticEncoder> } | undefined;

self.addEventListener('message', async ({ data }: MessageEvent) => {
  if (data?.type !== 'encode') return;
  try {
    const { version, text } = data;
    if ((version !== 'open' && version !== 'goodreads') || typeof text !== 'string') {
      throw new Error('Invalid mood search request.');
    }
    if (current?.version !== version) {
      const model = loadEncoder(version);
      current = { version, model };
      void model.catch(() => {
        if (current?.model === model) current = undefined;
      });
    }
    const vector = encodeStatic(await current!.model, text);
    self.postMessage({ type: 'vector', vector }, { transfer: [vector.buffer] });
  } catch (error) {
    self.postMessage({ type: 'error', what: error instanceof Error ? error.message : 'Mood search failed.' });
  }
});
