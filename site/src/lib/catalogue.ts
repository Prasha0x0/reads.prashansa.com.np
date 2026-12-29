import { fetchVerified, loadManifest, ManifestChanged } from './manifest.ts';
import type { CatalogueRow, Manifest } from './types.ts';

export type SharedFile = Manifest['catalogue']['files'][number];
type PackedRow = [
  number, string, string, string, number | null, number | null, string | null, string[], string | null,
];

export function sharedFiles(manifest: Manifest, group: string): SharedFile[] {
  return manifest.catalogue.files.filter(file =>
    file.path.split('/').pop()?.split('.')[0] === group
  );
}

export async function readSharedJSON<T>(file: SharedFile, pinned?: Manifest): Promise<T> {
  const bytes = await fetchVerified(file, pinned);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as T;
}

function unpack([id, work, title, authors, year, coverId, lang, subjects, wikipedia]: PackedRow): CatalogueRow {
  return { id, work, title, authors, year, coverId, lang, subjects, wikipedia, displayTitle: wikipedia };
}

const releases = new WeakMap<Manifest, Map<string, Promise<CatalogueRow[]>>>();

function cataloguePart(file: SharedFile, manifest: Manifest): Promise<CatalogueRow[]> {
  let parts = releases.get(manifest);
  if (!parts) { parts = new Map(); releases.set(manifest, parts); }
  const cached = parts.get(file.path);
  if (cached) return cached;
  const part = readSharedJSON<PackedRow[]>(file, manifest).then(rows => rows.map(unpack));
  parts.set(file.path, part);
  part.catch(() => parts.delete(file.path));
  return part;
}

export async function catalogueManifest(built?: string) {
  let m = await loadManifest();
  if (built !== undefined && m.built !== built) {
    m = await loadManifest({ force: true });
    if (m.built !== built) throw new ManifestChanged('Catalogue release changed.');
  }
  return m;
}

async function readRows(ids: number[], manifest: Manifest) {
  const found = new Map<number, CatalogueRow>();
  const wanted = [...new Set(ids.filter(id => Number.isSafeInteger(id) && id >= 0))];
  await Promise.all(sharedFiles(manifest, 'catalogue').map(async file => {
    const { start, rows } = file;
    if (start == null || rows == null) throw new Error('Missing catalogue range.');
    const local = wanted.filter(id => id >= start && id < start + rows);
    if (!local.length) return;
    const part = await cataloguePart(file, manifest);
    for (const id of local) {
      const row = part[id - start];
      if (row?.id === id) found.set(id, row);
    }
  }));
  return found;
}

/** Read all requested rows from one release. Scored ids require their reply's built. */
export async function getRows(ids: number[], built?: string): Promise<Map<number, CatalogueRow>> {
  if (!ids.length) return new Map();
  return readRows(ids, await catalogueManifest(built));
}

export async function getWork(work: string, built?: string): Promise<CatalogueRow | undefined> {
  if (!/^OL\d+W$/.test(work)) return;
  const manifest = await catalogueManifest(built);
  for (const file of sharedFiles(manifest, 'catalogue')) {
    const row = (await cataloguePart(file, manifest)).find(book => book.work === work);
    if (row) return row;
  }
}

export async function getDescription(id: number, built?: string): Promise<string | null> {
  if (!Number.isSafeInteger(id) || id < 0) return null;
  const manifest = await catalogueManifest(built);
  const file = sharedFiles(manifest, 'desc').find(({ start, rows }) =>
    start != null && rows != null && id >= start && id < start + rows
  );
  if (!file) return null;
  const descriptions = await readSharedJSON<Record<string, string>>(file, manifest);
  return descriptions[String(id)] ?? null;
}

export async function getShelves() {
  const manifest = await loadManifest();
  const [file] = sharedFiles(manifest, 'shelves');
  if (!file) return [];
  const shelves = await readSharedJSON<{ title: string; rule: string; ids: number[] }[]>(file, manifest);
  const rows = await readRows(shelves.flatMap(shelf => shelf.ids), manifest);
  return shelves.map(({ title, rule, ids }) => ({
    title, rule, books: ids.flatMap(id => rows.get(id) ?? []),
  }));
}
