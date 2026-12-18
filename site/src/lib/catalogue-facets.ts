import { createManifestClient } from './manifest.ts';
import { facetRow, type FacetRow } from './pick-facets.ts';
import type { Manifest } from './types.ts';

const client = createManifestClient();
type Entry = { id: number; work: string; lang: unknown; year: unknown; subjects: unknown };

async function visit(manifest: Manifest, accept: (entry: Entry) => void, done?: () => boolean) {
  const files = manifest.catalogue.files.filter(file => /(?:^|\/)catalogue\./.test(file.path));
  if (!files.length && manifest.catalogue.n) throw new Error('Catalogue rows unavailable');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const file of files) {
    const bytes = await client.fetchVerified(file, manifest, true);
    const data = JSON.parse(decoder.decode(bytes));
    for (const row of Array.isArray(data) ? data : data.rows) {
      if (Array.isArray(row)) {
        accept({ id: row[0], work: row[1], year: row[4], lang: row[6], subjects: row[7] });
      } else accept(row);
    }
    if (done?.()) break;
  }
}

let cache: { built: string; rows: Promise<FacetRow[]> } | undefined;

export function catalogueFacets(manifest: Manifest): Promise<FacetRow[]> {
  if (cache?.built === manifest.built) return cache.rows;
  const rows: FacetRow[] = [];
  const pending = visit(manifest, row => rows.push(facetRow(row.id, row.lang, row.year, row.subjects)))
    .then(() => rows);
  cache = { built: manifest.built, rows: pending };
  void pending.catch(() => {
    if (cache?.rows === pending) cache = undefined;
  });
  return pending;
}

export async function workIds(manifest: Manifest, keys: string[]) {
  const wanted = new Set(keys);
  const found = new Map<string, number>();
  if (wanted.size) await visit(manifest, row => {
    if (wanted.delete(row.work)) found.set(row.work, row.id);
  }, () => !wanted.size);
  return keys.flatMap(key => found.has(key) ? [found.get(key)!] : []).slice(0, 10);
}
