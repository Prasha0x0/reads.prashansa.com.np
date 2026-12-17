import type { Lookup, LookupReply, LookupResults } from '../workers/search.ts';

let worker: Worker | undefined;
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

export function lookup<R extends Lookup>(request: R): Promise<LookupResults[R['kind']]> {
  return new Promise((resolve, reject) => {
    const source = catalogueWorker();
    const key = ++nextKey;
    function cleanup() {
      source.removeEventListener('message', receive);
      source.removeEventListener('error', fail);
    }
    function fail() {
      cleanup();
      reject(new Error('The catalogue could not open.'));
    }
    function receive({ data }: MessageEvent<LookupReply>) {
      if (data.type !== 'lookup' || data.key !== key) return;
      cleanup();
      if ('error' in data) reject(new Error(data.error));
      else resolve(data.value as LookupResults[R['kind']]);
    }
    source.addEventListener('error', fail);
    source.addEventListener('message', receive);
    source.postMessage({ type: 'lookup', key, request });
  });
}

// The starting shelves in the static shell use this interface.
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
