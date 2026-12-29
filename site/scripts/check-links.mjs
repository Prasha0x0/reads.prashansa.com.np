import { glob, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const origin = 'https://pustak.prashansa.com.np';
const ownOrigins = new Set([origin, 'https://reads.prashansa.com.np']);
const ids = new Map();
const errors = [];

async function resolveFile(pathname) {
  const path = resolve(dist, '.' + decodeURIComponent(pathname));
  for (const candidate of [path, join(path, 'index.html'), path + '.html']) {
    const rel = relative(dist, candidate);
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) continue;
    if ((await stat(candidate, { throwIfNoEntry: false }))?.isFile()) return candidate;
  }
}

async function hasAnchor(path, fragment) {
  if (!ids.has(path)) {
    const html = await readFile(path, 'utf8');
    ids.set(path, new Set(Array.from(html.matchAll(/\sid=["']([^"']+)["']/gi), m => m[1])));
  }
  return ids.get(path).has(decodeURIComponent(fragment));
}

for await (const file of glob('**/*.html', { cwd: dist })) {
  const page = '/' + file.split(sep).join('/').replace(/index\.html$/, '');
  const html = await readFile(join(dist, file), 'utf8');
  const tags = html.replace(/<!--[\s\S]*?-->|(<script\b[^>]*>)[\s\S]*?<\/script>/gi, '$1');
  for (const [tag] of tags.matchAll(/<(?:a|link|script|img|source)\b[^>]*>/gi)) {
    for (const [, attr, value] of tag.matchAll(/\s(href|src|srcset)\s*=\s*["']([^"']*)["']/gi)) {
      const refs = attr.toLowerCase() === 'srcset'
        ? value.split(',').map(item => item.trim().split(/\s+/)[0])
        : [value];
      for (const ref of refs) {
        const url = new URL(ref.replaceAll('&amp;', '&'), new URL(page, origin));
        if (!ownOrigins.has(url.origin)) continue;
        const target = await resolveFile(url.pathname);
        // A fragment with '=' carries page state (/read/#w=OL1W), not an element id.
        const anchor = url.hash.slice(1);
        if (!target || (anchor && !anchor.includes('=') && !await hasAnchor(target, anchor))) {
          errors.push(`${file}: ${ref}`);
        }
      }
    }
  }
  // HTML compression can drop the space between a link and the next word ("goodbooks-10kby").
  for (const [glued] of tags.matchAll(/\w<\/(?:a|cite)>[A-Za-z(]|[a-z]<(?:a|cite)[\s>]/g)) {
    errors.push(`${file}: missing space around a link near "${glued}"`);
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log('Internal links and anchors passed.');
}
