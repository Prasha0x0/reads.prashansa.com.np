import type { ProfileBook } from '../lib/types.ts';
import type { Unmatched } from './store.ts';

class LibraryImport extends HTMLElement {
  private worker?: Worker;
  private sequence = 0;
  private listeners = new AbortController();

  connectedCallback() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    const input = this.querySelector('input')!;
    const button = this.querySelector('button')!;
    const status = this.querySelector<HTMLElement>('[role=status]')!;
    const cancel = () => { this.sequence++; this.worker?.terminate(); this.worker = undefined; };
    const start = async (file: File) => {
      cancel();
      const sequence = this.sequence;
      status.textContent = 'Reading your file.';
      const fail = (message: string) => {
        if (sequence !== this.sequence) return;
        cancel();
        status.textContent = message;
      };
      try {
        const [text, store] = await Promise.all([file.text(), import('./store.ts')]);
        if (sequence !== this.sequence) return;
        if (/\.json$/i.test(file.name)) {
          await store.restore(text);
          if (sequence === this.sequence) status.textContent = 'Your library has been restored.';
          return;
        }
        const worker = new Worker(new URL('../workers/importer.ts', import.meta.url), { type: 'module' });
        this.worker = worker;
        worker.onerror = () => fail('Matching stopped. Choose the file again to retry.');
        worker.onmessage = async ({ data }) => {
          if (sequence !== this.sequence) return;
          if (data.type === 'error') return fail(String(data.what ?? 'The file could not be matched.'));
          if (data.type === 'progress') {
            status.textContent = `Matching books (${data.done} of ${data.total}).`;
          } else if (data.type === 'result') {
            try {
              const books = data.matched.map((book: ProfileBook) => ({
                id: book.id, rating: book.rating, shelf: book.shelf, date: book.date, source: 'import' as const,
              }));
              await store.finishImport(books, data.unmatched as Unmatched[]);
              if (sequence === this.sequence) {
                status.textContent = '';
                cancel();
              }
            } catch { fail('The matched books could not be added.'); }
          }
        };
        status.textContent = 'Matching your library.';
        worker.postMessage({ type: 'import', name: file.name, text });
      } catch { fail('This file could not be imported. Choose a library export or a Pustak JSON backup.'); }
    };
    button.onclick = () => input.click();
    input.onchange = () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) void start(file);
    };
    this.ondragover = event => event.preventDefault();
    this.ondrop = event => {
      event.preventDefault();
      const file = event.dataTransfer?.files[0];
      if (file) void start(file);
    };
    document.addEventListener('pustak:clearing', () => { cancel(); status.textContent = ''; }, { signal });
  }

  disconnectedCallback() {
    this.listeners.abort();
    this.sequence++;
    this.worker?.terminate();
  }
}

customElements.define('pustak-import', LibraryImport);
