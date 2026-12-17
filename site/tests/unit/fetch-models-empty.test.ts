import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fetchModels } from '../../scripts/fetch-models.mjs';

test('an empty lock clears the old manifest and shards on an offline rebuild', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pustak-empty-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lockPath = join(root, 'lock.json');
  const directory = join(root, 'models');
  await writeFile(lockPath, JSON.stringify({ release: null, files: [] }), 'utf8');
  const opts = { directory, lockPath, offline: true };
  await fetchModels(opts);
  await mkdir(join(directory, 'shared'), { recursive: true });
  await writeFile(join(directory, 'manifest.json'), '{}', 'utf8');
  await writeFile(join(directory, 'shared', 'old.bin'), new Uint8Array([1]));
  const log = t.mock.method(console, 'log', () => {});
  await fetchModels(opts);
  assert.deepEqual(await readdir(directory), []);
  const messages = log.mock.calls.map(call => call.arguments.join(' ')).join('\n');
  assert.match(messages, /manifest\.json/);
  assert.match(messages, /old\.bin/);
  await fetchModels(opts);
});
