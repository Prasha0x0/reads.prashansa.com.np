import { createScorer } from '../lib/scorer.ts';
import type { ScoreRequest } from '../lib/scorer-protocol.ts';
import { savedFilters } from '../lib/pick-preferences.ts';
import { candidateMask, hasFilters } from '../lib/pick-facets.ts';
import { catalogueFacets } from '../lib/catalogue-facets.ts';

const dispatch = createScorer(message => self.postMessage(message), undefined, async manifest => {
  const filters = await savedFilters();
  if (!hasFilters(filters)) return undefined;
  return candidateMask(manifest.catalogue.n, await catalogueFacets(manifest), filters);
});
self.onmessage = (event: MessageEvent<ScoreRequest>) => { void dispatch(event.data); };
