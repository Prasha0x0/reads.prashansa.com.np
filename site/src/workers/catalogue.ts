import type { Book, Request, Result } from '../client/catalogue.ts';

interface Entry { path: string }
interface Manifest { catalogue: { files: Entry[] } }
interface ShelfRow { title: string; rule: string; ids: number[] }

async function readJson(path: string, cache: RequestCache = 'default') {
  const response = await fetch(`/models/${path}`, { cache });
  if (!response.ok) throw new Error(`Could not load ${path}.`);
  return response.json();
}

async function lookup(request: Request): Promise<Result> {
  const manifest: Manifest = await readJson('manifest.json', 'no-store');
  const files = manifest.catalogue.files;
  const shelves: ShelfRow[] = [];
  const wanted = new Set<number>();
  if (request.type === 'shelves') {
    const entry = files.find(file => /^shared\/shelves\.[\w-]+\.json$/.test(file.path));
    if (!entry) throw new Error('This release has no starting shelves.');
    shelves.push(...await readJson(entry.path));
    for (const shelf of shelves) for (const id of shelf.ids) wanted.add(id);
  }

  const found = new Map<number, Book>();
  const query = request.type === 'search' ? request.query.trim().toLocaleLowerCase() : '';
  for (const entry of files) {
    if (!/^shared\/catalogue\.[\w-]+\.\d+\.json$/.test(entry.path)) continue;
    if (request.type === 'shelves' && found.size === wanted.size) break;
    const rows: Book[] = await readJson(entry.path);
    for (const row of rows) {
      if (request.type === 'book' && row.work === request.work) return { type: 'book', book: row };
      if (request.type === 'search' && row.title.toLocaleLowerCase().includes(query)) {
        found.set(row.id, row);
        if (found.size === 12) return { type: 'search', books: [...found.values()] };
      }
      if (request.type === 'shelves' && wanted.has(row.id)) found.set(row.id, row);
    }
  }
  if (request.type === 'book') return { type: 'book' };
  if (request.type === 'search') return { type: 'search', books: [...found.values()] };
  return {
    type: 'shelves',
    shelves: shelves.map(({ title, rule, ids }) => ({
      title, rule, books: ids.flatMap(id => found.get(id) ?? []),
    })),
  };
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    self.postMessage(await lookup(data));
  } catch {
    self.postMessage({ error: 'The catalogue could not load. Try again.' });
  }
};
