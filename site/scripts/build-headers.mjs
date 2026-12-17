import { createHash } from 'node:crypto';
import { glob, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const hashes = { script: new Set(), style: new Set() };

for await (const file of glob('**/*.html', { cwd: dist })) {
  const html = (await readFile(join(dist, file), 'utf8')).replace(/\r\n?/g, '\n');
  const tags = html.replace(/<!--[\s\S]*?-->/g, '').replace(
    /<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi,
    (whole, name, attrs, body) => {
      if (!/\ssrc\s*=/i.test(attrs)) {
        const digest = createHash('sha256').update(body, 'utf8').digest('base64');
        hashes[name.toLowerCase()].add(`'sha256-${digest}'`);
      }
      return `<${name}${attrs}>`;
    },
  );
  for (const [tag] of tags.matchAll(/<[a-z][^>]*>/gi)) {
    if (/\s(?:style|on[a-z]+)\s*=|\s(?:href|src)\s*=\s*["']?\s*javascript:/i.test(tag)) {
      throw new Error(`${file}: inline attribute blocked by CSP in ${tag.slice(0, 100)}`);
    }
  }
}

const policy = [
  "default-src 'self'",
  ["script-src 'self'", ...[...hashes.script].sort()].join(' '),
  ["style-src 'self'", ...[...hashes.style].sort()].join(' '),
  "img-src 'self' https://covers.openlibrary.org https://archive.org https://*.archive.org data: blob:",
  "connect-src 'self' https://*.wikipedia.org",
  "worker-src 'self' blob:",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

await writeFile(join(dist, '_headers'), `/*
  Content-Security-Policy: ${policy}
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()

/_astro/*
  Cache-Control: public, max-age=31536000, immutable

/models/*
  Cache-Control: public, max-age=31536000, immutable

/models/manifest.json
  ! Cache-Control
  Cache-Control: no-store
`, 'utf8');
