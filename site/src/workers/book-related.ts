import { readCfRow, readVec64 } from '../lib/artifacts.ts';
import { getRows } from '../lib/catalogue.ts';
import { fetchVerified, fileRecord, loadManifest, ManifestChanged } from '../lib/manifest.ts';
import type { Version } from '../lib/types.ts';

export interface RelatedLookup {
  kind: 'related';
  shelf: 'cf' | 'text';
  id: number;
  version: Version | null;
  limit: number;
}

interface Match { id: number; score: number }

function compare(a: Match, b: Match) {
  return b.score - a.score || a.id - b.id;
}

function nearest(prefix: ReturnType<typeof readVec64>, id: number, limit: number) {
  const { values, scales, rows, cols } = prefix;
  const best: Match[] = [];
  const start = id * cols;
  let queryNorm = 0;
  for (let j = 0; j < cols; j++) queryNorm += values[start + j] ** 2;
  queryNorm = Math.sqrt(queryNorm);
  for (let other = 0; other < rows; other++) {
    if (other === id) continue;
    let score = 0;
    if (queryNorm && scales[id] && scales[other]) {
      let dot = 0;
      let norm = 0;
      const offset = other * cols;
      for (let j = 0; j < cols; j++) {
        const x = values[offset + j];
        dot += values[start + j] * x;
        norm += x * x;
      }
      // Positive per-row scales cancel in cosine similarity.
      if (norm) score = dot / (queryNorm * Math.sqrt(norm));
    }
    if (best.length === limit && score <= best[limit - 1].score) continue;
    const match = { id: other, score };
    let pos = best.length;
    while (pos && compare(match, best[pos - 1]) < 0) pos--;
    best.splice(pos, 0, match);
    if (best.length > limit) best.pop();
  }
  return best.map(match => match.id);
}

export async function relatedBooks(request: RelatedLookup, built: string) {
  const manifest = await loadManifest();
  if (manifest.built !== built) throw new ManifestChanged('Catalogue release changed.');
  const { id, limit } = request;
  if (!Number.isSafeInteger(id) || id < 0 || id >= manifest.catalogue.n ||
      !Number.isSafeInteger(limit) || limit <= 0) throw new RangeError('Invalid related book request.');
  const version = request.version && manifest.versions[request.version] ? request.version :
    (Object.keys(manifest.versions) as Version[]).find(key => manifest.versions[key]?.default);
  if (!version) throw new Error('Missing model version.');

  let ids: number[];
  if (request.shelf === 'cf') {
    const record = fileRecord(manifest, 'cf', version, id);
    const row = readCfRow(await fetchVerified(record, manifest), id - (record.start ?? 0));
    ids = Array.from(row.ids, (other, i) => ({ id: other, score: row.weights[i] }))
      .filter(match => match.id !== id).sort(compare).slice(0, limit).map(match => match.id);
  } else {
    const record = fileRecord(manifest, 'vec64', version);
    const prefix = readVec64(await fetchVerified(record, manifest));
    if (prefix.rows !== manifest.catalogue.n) throw new RangeError('Invalid prefix row count.');
    ids = nearest(prefix, id, limit);
  }
  const rows = await getRows(ids, built);
  return ids.flatMap(key => {
    const row = rows.get(key);
    return row ? [row] : [];
  });
}
