import { getDescription, getRows, getWork } from '../lib/catalogue.ts';
import { ManifestChanged } from '../lib/manifest.ts';
import type { Lookup } from './search.ts';
import { relatedBooks, type RelatedLookup } from './book-related.ts';

export type PinnedLookup = Extract<Lookup, {kind: 'rows' | 'work' | 'description'}> | RelatedLookup;

/** Resolve book details and related shelves against one catalogue release. */
self.onmessage = async ({ data }: MessageEvent<{ key: number; built: string; request: PinnedLookup }>) => {
  const { key, built, request } = data;
  try {
    let value;
    switch (request.kind) {
      case 'rows': value = await getRows(request.ids, built); break;
      case 'work': value = await getWork(request.work, built); break;
      case 'description': value = await getDescription(request.id, built); break;
      case 'related': value = await relatedBooks(request, built); break;
    }
    self.postMessage({ type: 'lookup', key, built, value });
  } catch (error) {
    self.postMessage({ type: 'lookup', key, built, changed: error instanceof ManifestChanged,
      error: error instanceof Error ? error.message : 'Catalogue lookup failed.' });
  }
};
