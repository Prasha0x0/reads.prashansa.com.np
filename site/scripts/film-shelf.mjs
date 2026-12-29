import { readFile, writeFile } from 'node:fs/promises';
import { createScorer } from '../src/lib/scorer.ts';

const root = new URL('../public/models/', import.meta.url);
const read = path => readFile(new URL(path, root));
export async function scoreShelf() {
  const manifest = JSON.parse(await read('manifest.json'));
  const version = Object.keys(manifest.versions).find(key => manifest.versions[key].default);
  const input = [1, 7, 15, 17, 29].map(id => ({ id, source: 'pick', shelf: 'read', rating: 5 }));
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
  return { command: 'node scripts/film-shelf.mjs', built: manifest.built, version,
    map: files.map[0].path, clusters: files.clusters[0].path, seed: 17, input, settings, output, titles };
}
if (import.meta.main) await writeFile(new URL('../src/data/film-shelf.json', import.meta.url),
  JSON.stringify(await scoreShelf(), null, 2) + '\n');
