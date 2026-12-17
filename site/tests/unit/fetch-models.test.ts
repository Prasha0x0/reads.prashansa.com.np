import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fetchModels } from '../../scripts/fetch-models.mjs';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'pustak-models-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bytes = Buffer.from('a small catalogue\n');
  let requests = 0;
  const host = 'localhost';
  const server = createServer((_req, res) => {
    requests++;
    res.end(bytes);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const entry = {
    path: 'shared/catalogue.test.0.json',
    url: `http://${host}:${address.port}/sample`,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  const options = { lockPath: join(root, 'lock.json'), directory: join(root, 'models') };
  const target = join(options.directory, entry.path);
  const lock = async () => writeFile(options.lockPath, JSON.stringify({ release: 'test', files: [entry] }), 'utf8');
  await lock();
  return { bytes, entry, lock, options, target, requests: () => requests };
}

test('fetch_skips_good_files', async t => {
  const f = await fixture(t);
  await fetchModels(f.options);
  assert.deepEqual(await readFile(f.target), f.bytes);
  assert.equal(f.requests(), 1);
  await fetchModels(f.options);
  await fetchModels({ ...f.options, offline: true });
  assert.equal(f.requests(), 1);
});

test('fetch_fails_on_bad_hash', async t => {
  const f = await fixture(t);
  f.entry.sha256 = '0'.repeat(64);
  await f.lock();
  await mkdir(dirname(f.target), { recursive: true });
  await writeFile(f.target, 'previous file', 'utf8');
  await assert.rejects(fetchModels({ ...f.options, offline: true }), /catalogue\.test\.0\.json/);
  assert.equal(f.requests(), 0);
  await assert.rejects(fetchModels(f.options), /catalogue\.test\.0\.json: SHA-256 mismatch/);
  assert.equal(f.requests(), 4);
  assert.equal(await readFile(f.target, 'utf8'), 'previous file');
});
