export interface Book {
  id: number;
  work: string;
  title: string;
  authors?: string[];
  year?: number;
  subjects?: string[];
}

export interface Shelf {
  title: string;
  rule: string;
  books: Book[];
}

export type Request =
  | { type: 'shelves' }
  | { type: 'book'; work: string }
  | { type: 'search'; query: string };

export type Result =
  | { type: 'shelves'; shelves: Shelf[] }
  | { type: 'book'; book?: Book }
  | { type: 'search'; books: Book[] };

export function readCatalogue(request: Request): Promise<Result> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/catalogue.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<Result | { error: string }>) => {
      worker.terminate();
      if ('error' in data) reject(new Error(data.error));
      else resolve(data);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error('The catalogue could not open.'));
    };
    worker.postMessage(request);
  });
}

export function bookLink(book: Book) {
  const link = document.createElement('a');
  link.href = `/book/?w=${encodeURIComponent(book.work)}`;
  link.textContent = book.title;
  return link;
}
