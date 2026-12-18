import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createManifestClient } from '../../src/lib/manifest.ts';
import type { FileRecord, Manifest } from '../../src/lib/types.ts';

function release(built: string, directions: number[]) {
  const assets = new Map<string, Uint8Array>();
  function asset(role: string, bytes: Uint8Array, part?: number): FileRecord {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const ext = role === 'query' || role === 'tokenizer' ? 'json' : 'bin';
    const path = `shared/query/${role}.${sha256.slice(0, 10)}${part === undefined ? '' : `.${part}`}.${ext}`;
    assets.set(`/models/${path}`, bytes);
    return { path, sha256, bytes: bytes.length };
  }
  function json(role: string, obj: unknown) {
    return asset(role, new TextEncoder().encode(JSON.stringify(obj)));
  }
  function binary(role: string, kind: number, rows: number, payload: number[], part?: number) {
    const bytes = new Uint8Array(32 + payload.length);
    bytes.set(new TextEncoder().encode('PUSTAK01'));
    const view = new DataView(bytes.buffer);
    view.setUint16(8, kind, true);
    view.setUint16(10, kind === 1 || kind === 10 ? 1 : 2, true);
    view.setUint32(12, rows, true);
    view.setUint32(16, 1, true);
    bytes.set(payload, 32);
    return asset(role, bytes, part);
  }
  const tokenizer = json('tokenizer', {
    version: '1.0', truncation: null, padding: null, normalizer: null,
    pre_tokenizer: { type: 'Whitespace' }, decoder: null, post_processor: null, added_tokens: [],
    model: { type: 'WordLevel', vocab: { '[UNK]': 0, river: 1 }, unk_token: '[UNK]' },
  });
  const emb = binary('emb', 10, 2, [9, 1]);
  const scale = binary('scale', 11, 2, [0, 60, 0, 60]);
  const files = Object.fromEntries([tokenizer, emb, scale].map(r => {
    const name = r.path.split('/').pop()!;
    return [name.split('.')[0], name];
  }));
  const query = json('query', { dim: 1, vocab: 2, normalize: false, files });
  const moodvec = directions.map((v, i) => ({
    ...binary('moodvec', 1, 1, [v], i), start: i, rows: 1,
  }));
  const moodscale = binary('moodscale', 2, directions.length, directions.flatMap(() => [0, 60]));
  const manifest: Manifest = {
    schema: 1, built, catalogue: { n: directions.length, files: [] },
    versions: { open: {
      default: true, dim: 1, params: { dim: 1, k_neigh: 1, w_cf: 0, w_txt: 1, w_pop: 0 },
      files: {}, pop_max: 0, runs: [], card: '',
    } },
    mood: {
      dim: 1, pca_dims: 0, variant: 'q1-40k', runs: [],
      files: { query: [query, tokenizer, emb, scale], moodvec, moodscale: [moodscale] },
    },
  };
  return { manifest, assets };
}

test('manifest checks mood file roles, shapes, hashes, limits and row coverage', async () => {
  const { manifest } = release('A', [1, 1]);
  const client = (m: Manifest) => createManifestClient(async () => Response.json(m));
  await client(manifest).loadManifest();
  const legacy = structuredClone(manifest);
  delete legacy.mood;
  await client(legacy).loadManifest();
  const mutations: Array<(m: NonNullable<Manifest['mood']>) => void> = [
    m => { m.files = {}; },
    m => { m.pca_dims = 2; },
    m => { m.pca_dims = 1; },
    m => { m.files.moodpca = []; },
    m => { m.files.query.pop(); },
    m => { m.files.query.push(m.files.query[0]); },
    m => { m.files.moodvec[1].start = 0; },
    m => { m.files.moodvec.pop(); },
    m => { m.files.moodvec[0].bytes++; },
    m => { m.files.moodscale[0].bytes--; },
    m => { m.files.query[0].sha256 = 'f'.repeat(64); },
    m => { m.files.query[0].bytes = 20 * 1024 * 1024 + 1; },
  ];
  for (const mutate of mutations) {
    const invalid = structuredClone(manifest);
    mutate(invalid.mood!);
    await assert.rejects(client(invalid).loadManifest());
  }
});

test('an active search restarts on an expired shard and ranks only the new release', async t => {
  const a = release('A', [127, 4, 3, 2]);
  const b = release('B', [1, 8, 8, 127]);
  let active = a;
  const expired = `/models/${a.manifest.mood!.files.moodvec[1].path}`;
  let inFlight = 0, maximum = 0, shardRequests = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/models/manifest.json') return Response.json(active.manifest);
    if (url.includes('/moodvec.')) {
      shardRequests++;
      maximum = Math.max(maximum, ++inFlight);
      await new Promise(resolve => setTimeout(resolve, 1));
      inFlight--;
    }
    if (active === a && url === expired) {
      active = b;
      return new Response(null, { status: 410 });
    }
    const bytes = active.assets.get(url);
    assert.ok(bytes);
    return new Response(Uint8Array.from(bytes));
  });
  const replies: Array<{ type: string; built: string; empty: boolean; picks: { id: number }[] }> = [];
  let handle!: (event: { data: object }) => Promise<void>;
  const old = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', { configurable: true, value: {
    addEventListener: (_type: string, listener: typeof handle) => { handle = listener; },
    postMessage: (reply: typeof replies[number]) => { replies.push(reply); },
  } });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'self', old);
    else Reflect.deleteProperty(globalThis, 'self');
  });
  await import('../../src/workers/query.ts');
  const data = { type: 'encode', version: 'open', text: 'unknown', k: 2, exclude: [3] };
  await handle({ data });
  assert.equal(replies.length, 1);
  assert.equal(replies[0].empty, true);
  assert.deepEqual(replies[0].picks, []);
  assert.equal(shardRequests, 0);
  await handle({ data: { ...data, text: 'river' } });
  assert.equal(replies.length, 2);
  assert.equal(replies[1].type, 'picks');
  assert.equal(replies[1].built, 'B');
  assert.deepEqual(replies[1].picks.map(p => p.id), [1, 2]);
  assert.equal(maximum, 1);
});
