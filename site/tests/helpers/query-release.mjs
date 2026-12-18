import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Only the transport and the worker message port are replaced. The worker loads
// the manifest and verifies, decodes and ranks the exported files itself.
const [directory, text] = process.argv.slice(2);
globalThis.fetch = async path => {
  if (typeof path !== 'string' || !path.startsWith('/models/') || path.includes('..')) {
    throw new Error(`Unexpected release path ${path}`);
  }
  return new Response(await readFile(join(directory, path.slice('/models/'.length))));
};

let receive, reply;
globalThis.self = {
  addEventListener(type, listener) {
    if (type === 'message') receive = listener;
  },
  postMessage(message) {
    reply = message;
  },
};

await import('../../src/workers/query.ts');
await receive({ data: { type: 'encode', version: 'open', text, k: 5 } });
if (reply?.type !== 'picks') throw new Error(reply?.what ?? 'Missing worker response');
process.stdout.write(JSON.stringify(reply));
