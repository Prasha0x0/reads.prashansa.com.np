import { createHash } from 'node:crypto';
import { glob, readFile, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const source = fileURLToPath(new URL('../src/sw.ts', import.meta.url));
const files = new Map();

for (const pattern of ['**/index.html', '_astro/**/*', '404.html', 'favicon.svg', 'manifest.webmanifest']) {
  for await (const name of glob(pattern, { cwd: dist })) {
    const file = join(dist, name);
    if (!(await stat(file)).isFile()) continue;
    const path = '/' + name.split(sep).map(encodeURIComponent).join('/');
    files.set(path.replace(/\/index\.html$/, '/'), file);
  }
}

if (!files.has('/')) throw new Error('Build the Astro site before the service worker.');
const urls = [...files.keys()].sort();
const hash = createHash('sha256').update(await readFile(source));
for (const url of urls) {
  const digest = createHash('sha256').update(await readFile(files.get(url))).digest();
  hash.update(url).update('\0').update(digest);
}

await build({
  entryPoints: [source],
  outfile: join(dist, 'sw.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  define: {
    PRECACHE: JSON.stringify(urls),
    CACHE_VERSION: JSON.stringify(hash.digest('hex').slice(0, 20)),
  },
});
