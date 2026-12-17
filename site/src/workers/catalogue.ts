import { getDescription, getRows, getWork } from '../lib/catalogue.ts';
import { ManifestChanged } from '../lib/manifest.ts';
import type { Lookup } from './search.ts';

export type PinnedLookup = Extract<Lookup, {kind: 'rows' | 'work' | 'description'}>;

/** Resolve scorer ids using the release identified by built. */
self.onmessage = async ({ data }: MessageEvent<{ key: number; built: string; request: PinnedLookup }>) => {
  const { key, built, request } = data;
  try {
    let value;
    switch (request.kind) {
      case 'rows': value = await getRows(request.ids, built); break;
      case 'work': value = await getWork(request.work, built); break;
      case 'description': value = await getDescription(request.id, built); break;
    }
    self.postMessage({ type: 'lookup', key, built, value });
  } catch (error) {
    self.postMessage({ type: 'lookup', key, built, changed: error instanceof ManifestChanged,
      error: error instanceof Error ? error.message : 'Catalogue lookup failed.' });
  }
};
