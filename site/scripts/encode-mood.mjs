import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeStatic } from '../src/lib/static-encoder.ts';
import { loadTransformer } from '../src/lib/tiny-transformer.ts';

const directory = process.argv[2];
const read = name => readFile(join(directory, name));
const meta = JSON.parse(await read('query.json'));

async function halves(name) {
  const bytes = await read(name);
  if (bytes.length !== 2 * meta.vocab) throw Error('Invalid token column length');
  const values = new Float32Array(meta.vocab);
  for (let i = 0; i < values.length; i++) {
    const bits = bytes.readUInt16LE(2 * i);
    const exp = (bits >> 10) & 31;
    const frac = bits & 1023;
    if (exp === 31) throw Error('Nonfinite token column');
    const magnitude = exp ? (1024 + frac) * 2 ** (exp - 25) : frac * 2 ** -24;
    values[i] = bits & 32768 ? -magnitude : magnitude;
  }
  return values;
}

async function load() {
  if (meta.encoder_kind === 't1') {
    return loadTransformer(meta, async name => {
      const bytes = await read(name);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    });
  }
  const model = {
    tokenizer: JSON.parse(await read(meta.files.tokenizer)),
    emb: new Int8Array(await read(meta.files.emb)),
    scale: await halves(meta.files.scale),
    weights: meta.files.weights && await halves(meta.files.weights),
    dim: meta.dim,
    normalize: meta.normalize,
  };
  if (model.emb.length !== meta.vocab * meta.dim) throw Error('Invalid embedding table length');
  return { encode: text => encodeStatic(model, text) };
}

const model = await load();
const texts = JSON.parse(readFileSync(0, 'utf8'));
const output = Buffer.alloc(texts.length * meta.dim * 4);
for (const [index, text] of texts.entries()) {
  const row = model.encode(text);
  for (let j = 0; j < row.length; j++) output.writeFloatLE(row[j], (index * meta.dim + j) * 4);
}
process.stdout.write(output);
