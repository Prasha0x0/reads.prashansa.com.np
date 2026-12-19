import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { loadTransformer } from '../src/lib/tiny-transformer.ts';

const root = fileURLToPath(new URL('../public/models/', import.meta.url));
const manifest = JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8'));
const record = manifest.mood.files.query.find(file => /\/query\.[a-f0-9]{10}\.json$/.test(file.path));
const path = resolve(root, record.path);
const meta = JSON.parse(await readFile(path, 'utf8'));
const model = await loadTransformer(meta, async name => {
  const bytes = await readFile(resolve(dirname(path), name));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
});

const query = 'a slow mystery in the mountains';
const texts = ['family sagas', 'रेल', '', query, 'family sagas'];
const batch = model.encodeBatch([...texts, Array(9).fill('family').join(' ')], 8);
assert.equal(batch.pop(), null);
for (let i = 0; i < texts.length; i++) {
  if (batch[i] !== null) assert.deepEqual(batch[i], model.encode(texts[i]));
}
assert.deepEqual(model.encodeBatch(texts, Infinity), texts.map(text => model.encode(text)));

for (let i = 0; i < 10; i++) model.encode(query);
const times = [];
for (let i = 0; i < 31; i++) {
  const start = performance.now();
  model.encode(query);
  times.push(performance.now() - start);
}
times.sort((a, b) => a - b);

// Sample separately so profiler overhead does not enter the latency distribution.
const session = new Session();
session.connect();
try {
  await session.post('Profiler.enable');
  await session.post('Profiler.start');
  const start = performance.now();
  do {
    model.encode(query);
  } while (performance.now() - start < 500);
  const { profile } = await session.post('Profiler.stop');
  const nodes = new Map(profile.nodes.map(node => [node.id, node.callFrame]));
  const microseconds = new Map();
  for (const [i, id] of profile.samples.entries()) {
    const frame = nodes.get(id);
    const name = frame.functionName || '(anonymous)';
    microseconds.set(name, (microseconds.get(name) ?? 0) + profile.timeDeltas[i]);
  }
  console.log(JSON.stringify({
    query, cpu: cpus()[0]?.model, node: process.version,
    dim: meta.dim, intermediate: meta.intermediate, layers: meta.layers,
    median_ms: times[15], p95_ms: times[29],
    sampled_self_ms: Object.fromEntries([...microseconds]
      .sort((a, b) => b[1] - a[1]).map(([name, us]) => [name, us / 1000])),
  }, null, 2));
} finally {
  session.disconnect();
}
