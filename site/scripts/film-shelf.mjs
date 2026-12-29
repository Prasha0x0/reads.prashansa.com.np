import { readFile, writeFile } from 'node:fs/promises';
import { readMap } from '../src/lib/artifacts.ts';
import { cleanLabel } from '../src/components/map/labels.ts';
import { createScorer } from '../src/lib/scorer.ts';

const root = new URL('../public/models/', import.meta.url);
const read = path => readFile(new URL(path, root));
export async function scoreShelf() {
  const manifest = JSON.parse(await read('manifest.json'));
  const version = Object.keys(manifest.versions).find(key => manifest.versions[key].default);
  const input = [5, 24, 35, 48, 59].map(id => ({ id, source: 'pick', shelf: 'read', rating: 5 }));
  const settings = { gems: 0, varied: 0, k: 4 };
  let output;
  const scorer = createScorer(event => {
    if (event.type === 'error') throw Error(event.message);
    if (event.type === 'picks' && event.pass === 2) output = event.picks;
  }, async path => new Response(await read(String(path).replace(/^\/models\//, ''))));
  await scorer({ req: 1, type: 'init', version, seed: 17 });
  await scorer({ req: 2, type: 'recommend', profile: input, settings });
  if (!output?.length) throw Error('No final picks');
  const wanted = new Set([...input, ...output].map(book => book.id));
  const titles = {};
  for (const file of manifest.catalogue.files.filter(f => f.path.includes('/catalogue.'))) {
    if (![...wanted].some(id => id >= file.start && id < file.start + file.rows)) continue;
    for (const row of JSON.parse(await read(file.path))) {
      if (wanted.has(row[0])) titles[row[0]] = row[8] || row[2];
    }
  }
  const files = manifest.versions[version].files;
  const bytes = await read(files.map[0].path);
  const map = readMap(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const counts = new Map();
  for (let i = 2; i < map.length; i += 3) counts.set(map[i], (counts.get(map[i]) ?? 0) + 1);
  const labels = JSON.parse(await read(files.clusters[0].path))
    .sort((a,b) => counts.get(b.id) - counts.get(a.id))
    .slice(0,3).map(c => ({id:c.id, label:cleanLabel(c.label), center:c.center}));
  return { command: 'node scripts/film-shelf.mjs', built: manifest.built, version,
    popularity: files.pop[0].path, map: files.map[0].path, labels, seed: 17, input, settings, output, titles };
}
if (import.meta.main) await writeFile(new URL('../src/data/film-shelf.json', import.meta.url),
  JSON.stringify(await scoreShelf(), null, 2) + '\n');
