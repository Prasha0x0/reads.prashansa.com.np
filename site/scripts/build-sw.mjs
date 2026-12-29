import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const source = fileURLToPath(new URL('../src/sw.ts', import.meta.url));
const readerHandler = await readFile(new URL('../src/reader-sw.js', import.meta.url), 'utf8');
const files = new Map();

function entry(reference, page, extension) {
  const url = new URL(reference, new URL(page, 'https://build.invalid'));
  if (url.origin === 'https://build.invalid' && url.pathname.startsWith('/_astro/') &&
      extension.test(url.pathname)) files.set(url.pathname, join(dist, decodeURIComponent(url.pathname)));
}

function attribute(tag, name) {
  return tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
    ?.slice(1).find(value => value !== undefined);
}

for (const page of ['/', '/lab/', '/book/', '/read/', '/map/', '/how/', '/about/', '/404.html']) {
  const file = join(dist, page.endsWith('/') ? `${page}index.html` : page);
  files.set(page, file);
  const html = await readFile(file, 'utf8');
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const href = attribute(tag, 'href');
    if (href && attribute(tag, 'rel')?.toLowerCase().split(/\s+/).includes('stylesheet')) {
      entry(href, page, /\.css$/);
    }
  }
  for (const [, tag, body] of html.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script\s*>/gi)) {
    const src = attribute(tag, 'src');
    if (src) entry(src, page, /\.m?js$/);
    else if (attribute(tag, 'type') === 'module') {
      for (const [, specifier] of body.matchAll(/\b(?:import\s*|from\s*)["']([^"']+)["']/g)) {
        entry(specifier, page, /\.m?js$/);
      }
    }
  }
}

const urls = [...files.keys()].sort();
const hash = createHash('sha256').update(await readFile(source)).update(readerHandler);
for (const url of urls) {
  hash.update(url).update('\0').update(createHash('sha256').update(await readFile(files.get(url))).digest());
}
await build({
  entryPoints: [source], outfile: join(dist, 'sw.js'), bundle: true, format: 'iife',
  platform: 'browser', target: 'es2022', minify: true,
  banner: { js: readerHandler },
  define: {
    PRECACHE: JSON.stringify(urls),
    CACHE_VERSION: JSON.stringify(hash.digest('hex').slice(0, 20)),
  },
});
