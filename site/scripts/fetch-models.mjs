import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const site = fileURLToPath(new URL('../', import.meta.url));

export async function fileHash(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function emptyDirectory(directory, relative = '') {
  let entries;
  try {
    entries = await readdir(join(directory, relative), { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(relative, entry.name);
    if (entry.isDirectory()) await emptyDirectory(directory, path);
    await rm(join(directory, path), { recursive: entry.isDirectory(), force: true });
    console.log(`Removed ${path}`);
  }
}

export async function fetchModels({
  lockPath = join(site, 'models.lock.json'),
  directory = join(site, 'public', 'models'),
  offline = false,
} = {}) {
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  if (!Array.isArray(lock.files)) throw new Error('Expected a files array in models.lock.json');
  if (!lock.files.length) {
    console.log('no model files in the lock');
    await emptyDirectory(directory);
    return;
  }
  if (lock.release === null) throw new Error('Expected a release for a nonempty models lock');

  for (const file of lock.files) {
    try {
      if (typeof file.path !== 'string' ||
          !file.path.split('/').every(part => /^[a-z0-9_-][a-z0-9._-]*$/i.test(part))) {
        throw new Error('Invalid model path');
      }
      if (!/^[a-f0-9]{64}$/i.test(file.sha256) ||
          !Number.isSafeInteger(file.bytes) || file.bytes < 0) {
        throw new Error('Invalid size or SHA-256 in lock');
      }
      const expected = file.sha256.toLowerCase();
      const target = join(directory, file.path);
      try {
        if (await fileHash(target) === expected) continue;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (offline) throw new Error('Missing file or incorrect SHA-256 in offline mode');

      await mkdir(dirname(target), { recursive: true });
      for (let attempt = 0; ; attempt++) {
        let body;
        try {
          const response = await fetch(file.url, { signal: AbortSignal.timeout(120_000) });
          if (!response.ok) {
            await response.body?.cancel();
            throw new Error(`Download returned HTTP ${response.status}`);
          }
          body = Buffer.from(await response.arrayBuffer());
          if (createHash('sha256').update(body).digest('hex') !== expected) {
            throw new Error('SHA-256 mismatch');
          }
          if (body.length !== file.bytes) throw new Error('Size mismatch');
        } catch (error) {
          if (attempt === 3) throw error;
          await delay(100 * 2 ** attempt);
          continue;
        }
        const temporary = `${target}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, body, { flag: 'wx' });
          await rename(temporary, target);
        } finally {
          await rm(temporary, { force: true });
        }
        break;
      }
    } catch (error) {
      throw new Error(`${file?.path ?? '(unnamed file)'}: ${error.message}`, { cause: error });
    }
  }
}

if (import.meta.main) {
  try {
    await fetchModels({ offline: process.argv.slice(2).includes('--offline') });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
