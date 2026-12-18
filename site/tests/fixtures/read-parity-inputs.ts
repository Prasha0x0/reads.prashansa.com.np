import { readFile } from 'node:fs/promises';
import { readCfRow, readHeader, readPop, readVec, readVec64, readVecScale } from '../../src/lib/artifacts.ts';
import { fileRecord } from '../../src/lib/manifest.ts';
import type { FileRecord, Manifest } from '../../src/lib/types.ts';

const root = new URL('./parity/', import.meta.url);
const manifest: Manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
const version = process.argv[2];
if (version !== 'open' && version !== 'goodreads') throw new Error('Expected open or goodreads');
const model = manifest.versions[version];
if (!model) throw new Error(`Missing fixture version ${version}`);

async function bytes(record: FileRecord) {
  return Uint8Array.from(await readFile(new URL(record.path, root))).buffer;
}

const prefix = readVec64(await bytes(fileRecord(manifest, 'vec64', version)));
const scales = readVecScale(await bytes(fileRecord(manifest, 'vecscale', version)));
const rawPop = readPop(await bytes(fileRecord(manifest, 'pop', version)));
const factor = Math.fround(model.pop_max / 65535);
const pop = Array.from(rawPop, x => Math.fround(x * factor));
const full = new Int8Array(manifest.catalogue.n * model.dim);
for (const part of model.files.vec) {
  const table = readVec(await bytes(part));
  full.set(table.values, part.start! * model.dim);
}

const neighbours: [number, number, number][] = [];
for (const part of model.files.cf) {
  const buf = await bytes(part);
  const { rows } = readHeader(buf, 'cf');
  for (let i = 0; i < rows; i++) {
    const row = readCfRow(buf, i);
    row.ids.forEach((id, j) => neighbours.push([part.start! + i, id, row.weights[j]]));
  }
}

process.stdout.write(JSON.stringify({
  params: model.params,
  pop,
  neighbours,
  first: { cols: prefix.cols, values: Array.from(prefix.values), scales: Array.from(prefix.scales) },
  full: { cols: model.dim, values: Array.from(full), scales: Array.from(scales) },
}));
