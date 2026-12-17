import { fetchVerified, loadManifest } from './manifest.ts';
import type { CatalogueRow } from './types.ts';

type Manifest = Awaited<ReturnType<typeof loadManifest>>;
export type SharedFile = Manifest['catalogue']['files'][number];
type PackedRow = [
  number, string, string, string, number | null, number | null, string | null, string[], string | null,
];

export function sharedFiles(manifest: Manifest, group: string): SharedFile[] {
  return manifest.catalogue.files.filter(file =>
    file.path.split('/').pop()?.split('.')[0] === group
  );
}

export async function readSharedJSON<T>(file: SharedFile): Promise<T> {
  const bytes = await fetchVerified(file);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as T;
}

function unpack([id, work, title, authors, year, coverId, lang, subjects, wikipedia]: PackedRow): CatalogueRow {
  return { id, work, title, authors, year, coverId, lang, subjects, wikipedia };
}

const parts = new Map<string, Promise<CatalogueRow[]>>();

function cataloguePart(file: SharedFile): Promise<CatalogueRow[]> {
  let pending = parts.get(file.path);
  if (!pending) {
    pending = readSharedJSON<PackedRow[]>(file).then(rows => rows.map(unpack)).catch(error => {
      parts.delete(file.path);
      throw error;
    });
    parts.set(file.path, pending);
  }
  return pending;
}

export async function getRows(ids: number[]): Promise<Map<number, CatalogueRow>> {
  const found = new Map<number, CatalogueRow>();
  const wanted = [...new Set(ids.filter(id => Number.isSafeInteger(id) && id >= 0))];
  if (!wanted.length) return found;

  const manifest = await loadManifest();
  await Promise.all(sharedFiles(manifest, 'catalogue').map(async file => {
    const { start, rows } = file;
    if (start == null || rows == null) throw new Error('Missing catalogue range.');
    const local = wanted.filter(id => id >= start && id < start + rows);
    if (!local.length) return;
    const part = await cataloguePart(file);
    for (const id of local) {
      const row = part[id - start];
      if (row?.id === id) found.set(id, row);
    }
  }));
  return found;
}

export async function getWork(work: string): Promise<CatalogueRow | undefined> {
  if (!/^OL\d+W$/.test(work)) return;
  const manifest = await loadManifest();
  for (const file of sharedFiles(manifest, 'catalogue')) {
    const row = (await cataloguePart(file)).find(book => book.work === work);
    if (row) return row;
  }
}

export async function getDescription(id: number): Promise<string | null> {
  if (!Number.isSafeInteger(id) || id < 0) return null;
  const manifest = await loadManifest();
  const file = sharedFiles(manifest, 'desc').find(({ start, rows }) =>
    start != null && rows != null && id >= start && id < start + rows
  );
  if (!file) return null;
  const descriptions = await readSharedJSON<Record<string, string>>(file);
  return descriptions[String(id)] ?? null;
}

export async function getShelves() {
  const manifest = await loadManifest();
  const [file] = sharedFiles(manifest, 'shelves');
  if (!file) return [];
  const shelves = await readSharedJSON<{ title: string; rule: string; ids: number[] }[]>(file);
  const rows = await getRows(shelves.flatMap(shelf => shelf.ids));
  return shelves.map(({ title, rule, ids }) => ({
    title, rule, books: ids.flatMap(id => rows.get(id) ?? []),
  }));
}
