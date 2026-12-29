import { validSearch } from '../lib/search-input.ts';
import MiniSearch from 'minisearch';
import type { CatalogueRow } from '../lib/types.ts';
import type { getShelves } from '../lib/catalogue.ts';

export interface SearchDocument { id: number; title: string; authors: string }
type PackedDocument = [number, string, string];
export interface Hit { id: number; score: number }

export function createSearchIndex() {
  return new MiniSearch<SearchDocument>({
    fields: ['title', 'authors'],
    tokenize: text => text.normalize('NFKC').split(/[\s\p{P}]+/u).filter(Boolean),
    processTerm: term => term.normalize('NFKC').toLowerCase(),
    searchOptions: { prefix: term => term.length >= 2, fuzzy: term => term.length >= 4 && term.length <= 24 ? 1 : false, boost: { title: 2 } },
  });
}

export type SearchRequest = { type: 'init' | 'cancel' } | { type: 'query'; q: string; limit: number };
export type SearchReply =
  | { type: 'ready'; level: 'top' | 'full' }
  | { type: 'results'; q: string; hits: Hit[] }
  | { type: 'error'; what: string; partial: boolean };

export interface LookupResults {
  rows: Map<number, CatalogueRow>;
  work: CatalogueRow | undefined;
  description: string | null;
  shelves: Awaited<ReturnType<typeof getShelves>>;
}

export type Lookup =
  | { kind: 'rows'; ids: number[] }
  | { kind: 'work'; work: string }
  | { kind: 'description'; id: number }
  | { kind: 'shelves' };

type LookupRequest = { type: 'lookup'; request: Lookup; key: number };
export type LookupReply = { type: 'lookup'; key: number } & (
  { value: LookupResults[keyof LookupResults] } | { error: string }
);

let index: ReturnType<typeof createSearchIndex> | undefined;
let level: 'top' | 'full' | undefined;
let loading: Promise<void> | undefined;
let pendingQuery: Extract<SearchRequest, { type: 'query' }> | undefined;

function send(message: SearchReply | LookupReply) {
  self.postMessage(message);
}

function query(message: Extract<SearchRequest, { type: 'query' }>) {
  const hits = index!.search(message.q)
    .slice(0, Math.max(0, Math.trunc(message.limit)))
    .map(({ id, score }) => ({ id: Number(id), score }));
  send({ type: 'results', q: message.q, hits });
}

async function build() {
  const { readSharedJSON, sharedFiles } = await import('../lib/catalogue.ts');
  const { loadManifest } = await import('../lib/manifest.ts');
  const manifest = await loadManifest();
  index ??= createSearchIndex();

  async function add(file: Parameters<typeof readSharedJSON>[0]) {
    const tuples = await readSharedJSON<PackedDocument[]>(file);
    const docs = tuples.filter(([id]) => !index!.has(id))
      .map(([id, title, authors]) => ({ id, title, authors }));
    await index!.addAllAsync(docs, { chunkSize: 200 });
  }

  if (!level) {
    const [popular] = sharedFiles(manifest, 'search-top5k');
    if (!popular) throw new Error('The popular search file is missing.');
    await add(popular);
    level = 'top';
    send({ type: 'ready', level });
    if (pendingQuery) query(pendingQuery);
    pendingQuery = undefined;
  }
  for (const file of sharedFiles(manifest, 'search-full')) await add(file);
  level = 'full';
  send({ type: 'ready', level });
}

function init() {
  if (level) send({ type: 'ready', level });
  if (level === 'full' || loading) return;
  loading = build().catch(() => {
    if (!level) index = undefined;
    pendingQuery = undefined;
    send({
      type: 'error', partial: Boolean(level),
      what: level ? 'Only part of the catalogue is searchable.' : 'Search could not load. Try again.',
    });
  }).finally(() => { loading = undefined; });
}

async function lookup({ request, key }: LookupRequest) {
  try {
    const catalogue = await import('../lib/catalogue.ts');
    let value: LookupResults[keyof LookupResults];
    switch (request.kind) {
      case 'rows': value = await catalogue.getRows(request.ids); break;
      case 'work': value = await catalogue.getWork(request.work); break;
      case 'description': value = await catalogue.getDescription(request.id); break;
      case 'shelves': value = await catalogue.getShelves(); break;
    }
    send({ type: 'lookup', key, value });
  } catch {
    send({ type: 'lookup', key, error: 'The catalogue could not load. Try again.' });
  }
}

if (typeof self !== 'undefined' && typeof document === 'undefined') {
  self.onmessage = ({ data }: MessageEvent<SearchRequest | LookupRequest>) => {
    switch (data.type) {
      case 'lookup': void lookup(data); break;
      case 'init': init(); break;
      case 'cancel': pendingQuery = undefined; break;
      case 'query':
        if (!validSearch(data.q)) { send({ type: 'results', q: data.q, hits: [] }); break; }
        if (level) query(data);
        else pendingQuery = data;
        break;
    }
  };
}
