import type { Lookup, LookupResults } from '../workers/search.ts';
import type { PinnedLookup } from '../workers/catalogue.ts';
import type { CatalogueRow } from '../lib/types.ts';
import { ManifestChanged } from '../lib/manifest.ts';

let worker: Worker | undefined;
let pinnedWorker: Worker | undefined;
let nextKey = 0;

export function catalogueWorker(): Worker {
  if (!worker) {
    const instance = new Worker(new URL('../workers/search.ts', import.meta.url), { type: 'module' });
    instance.addEventListener('error', () => {
      instance.terminate();
      if (worker === instance) worker = undefined;
    });
    worker = instance;
  }
  return worker;
}

function pinnedCatalogueWorker(): Worker {
  if (!pinnedWorker) {
    const instance = new Worker(new URL('../workers/catalogue.ts', import.meta.url), { type: 'module' });
    instance.addEventListener('error', () => {
      instance.terminate();
      if (pinnedWorker === instance) pinnedWorker = undefined;
    });
    pinnedWorker = instance;
  }
  return pinnedWorker;
}

type Results = LookupResults & { related: CatalogueRow[] };
interface Reply {
  type: string;
  key: number;
  built?: string;
  changed?: boolean;
  error?: string;
  value?: unknown;
}

export function lookup<R extends PinnedLookup>(request: R, built: string): Promise<Results[R['kind']]>;
export function lookup<R extends Lookup>(request: R): Promise<LookupResults[R['kind']]>;
export function lookup<R extends Lookup | PinnedLookup>(request: R, built?: string): Promise<Results[R['kind']]> {
  return new Promise((resolve, reject) => {
    const source = built === undefined ? catalogueWorker() : pinnedCatalogueWorker();
    const key = ++nextKey;
    function cleanup() {
      source.removeEventListener('message', receive);
      source.removeEventListener('error', fail);
    }
    function fail() {
      cleanup();
      reject(new Error('The catalogue could not open.'));
    }
    function receive({ data }: MessageEvent<Reply>) {
      if (data.type !== 'lookup' || data.key !== key) return;
      cleanup();
      if (data.built !== built || data.changed) reject(new ManifestChanged('Catalogue release changed.'));
      else if ('error' in data) reject(new Error(data.error));
      else resolve(data.value as Results[R['kind']]);
    }
    source.addEventListener('error', fail);
    source.addEventListener('message', receive);
    source.postMessage({ type: 'lookup', key, built, request });
  });
}

export interface Book {
  id: number;
  work: string;
  title: string;
  authors?: string[];
  year?: number;
  subjects?: string[];
}
export interface Shelf { title: string; rule: string; books: Book[] }

export async function readCatalogue(_request: { type: 'shelves' }): Promise<{ type: 'shelves'; shelves: Shelf[] }> {
  const shelves = await lookup({ kind: 'shelves' });
  return {
    type: 'shelves',
    shelves: shelves.map(shelf => ({
      ...shelf,
      books: shelf.books.map(({ id, work, title, authors, subjects, year }) => ({
        id, work, title, authors: authors ? [authors] : [], subjects, year: year ?? undefined,
      })),
    })),
  };
}

export function bookLink(book: Pick<Book, 'work' | 'title'>) {
  const link = document.createElement('a');
  link.href = `/book/?w=${encodeURIComponent(book.work)}`;
  link.textContent = book.title;
  return link;
}
