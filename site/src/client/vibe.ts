import { validSearch } from '../lib/search-input.ts';
import '../styles/vibe.css';
import { bookCard } from './book-card.ts';
import { lookup } from './catalogue.ts';
import { profile, ready, settings, score as requestScore } from './store.ts';
import { loadManifest } from '../lib/manifest.ts';
import type { CatalogueRow, Pick, ReaderManifest, Version } from '../lib/types.ts';

const PAGE_SIZE = 12;

/** The query Worker ranks the shared mood space itself. Older releases return a vector. */
type Encoded =
  | { type: 'vector'; request: number; vector: Float32Array }
  | { type: 'picks'; request: number; picks: Pick[]; empty: boolean; built: string };

interface SubjectReply {
  type: 'matches';
  request: number;
  matches: { id: number; label: string }[];
}

export class PustakVibe extends HTMLElement {
  private run?: AbortController;
  private request = 0;
  private lifetime?: AbortController;
  private encoder?: Worker;
  private results: CatalogueRow[] = [];
  private reader?: ReaderManifest;
  private home?: HTMLElement;

  connectedCallback() {
    this.home = this.closest<HTMLElement>('.home')!;
    this.lifetime = new AbortController();
    const { signal } = this.lifetime;
    this.querySelector('[data-more]')!.addEventListener('click', () => {
      this.appendPage()?.focus();
    }, { signal });
    const input = this.home.querySelector<HTMLInputElement>('#book-search')!;
    this.home.querySelector('[data-back]')!.addEventListener('click', () => {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    }, { signal });
    document.addEventListener('pustak:settings-changed', () => this.restore(), { signal });
    document.addEventListener('pustak:reset-picks', () => this.restore(), { signal });
    document.addEventListener('pustak:clearing', () => {
      this.restore();
      this.encoder?.terminate();
      this.encoder = undefined;
    }, { signal });
    input.addEventListener('input', () => this.restore(), { signal });
  }

  private clearResults() {
    this.results = [];
    this.reader = undefined;
    this.querySelector('ol')!.replaceChildren();
    this.querySelector<HTMLButtonElement>('[data-more]')!.hidden = true;
  }

  private setHeading(query?: string) {
    const home = this.home;
    if (!home) return;
    home.querySelector<HTMLElement>('[data-mood-title]')!.textContent =
      query === undefined ? '' : `Books for “${query}”`;
    home.toggleAttribute('data-mood-results', query !== undefined);
    home.querySelector<HTMLButtonElement>('[data-back]')!.hidden = query === undefined;
    home.querySelector<HTMLElement>('[data-personal-picks]')!.hidden = query === undefined;
  }

  private cancel() {
    if (!this.run) return;
    this.run.abort();
    this.encoder?.postMessage({ type: 'cancel', request: this.request });
    this.run = undefined;
  }

  private restore() {
    this.cancel();
    this.hidden = true;
    this.setHeading();
    this.clearResults();
  }

  disconnectedCallback() {
    this.lifetime?.abort();
    this.restore();
    this.encoder?.terminate();
    this.encoder = undefined;
  }

  private appendPage() {
    const list = this.querySelector('ol')!;
    const start = list.childElementCount;
    const rows = this.results.slice(start, start + PAGE_SIZE);
    const page = document.createDocumentFragment();
    let first: HTMLAnchorElement | undefined;
    for (const row of rows) {
      const { card, link } = bookCard(row, this.reader);
      const item = document.createElement('li');
      item.append(card);
      page.append(item);
      first ??= link;
    }
    list.append(page);
    this.querySelector<HTMLButtonElement>('[data-more]')!.hidden = list.childElementCount >= this.results.length;
    if (start === 0) {
      this.querySelector<HTMLElement>('[role=status]')!.textContent = 'Matched by meaning, not by title';
    }
    const books = rows.map(({ id, subjects }) => ({ id, subjects: subjects.slice(0, 8) }));
    this.encoder?.postMessage({ type: 'subjects', request: this.request, books });
    return first;
  }

  private showMatches({ data }: MessageEvent<SubjectReply>) {
    if (data.type !== 'matches' || data.request !== this.request || !this.run) return;
    for (const { id, label } of data.matches) {
      const byline = this.querySelector(`article[data-id="${id}"] .pick-meta`);
      if (!byline) continue;
      const line = document.createElement('p');
      line.className = 'mood-subject';
      line.dir = 'auto';
      line.textContent = `Matches “${label}”`;
      byline.after(line);
    }
  }

  private encode(
    text: string, version: Version, exclude: number[], signal: AbortSignal,
  ): Promise<Encoded> {
    signal.throwIfAborted();
    if (!this.encoder) {
      this.encoder = new Worker(new URL('../workers/query.ts', import.meta.url), { type: 'module' });
      this.encoder.addEventListener('message', event => this.showMatches(event));
    }
    const worker = this.encoder;
    const request = this.request;
    return new Promise((resolve, reject) => {
      const listeners = new AbortController();
      const options = { signal: listeners.signal };
      const fail = (error: unknown) => {
        listeners.abort();
        worker.terminate();
        this.encoder = undefined;
        reject(error);
      };
      signal.addEventListener('abort', () => {
        listeners.abort();
        reject(signal.reason);
      }, options);
      worker.addEventListener('message', ({ data }) => {
        if (data?.request !== request) return;
        if (data.type === 'error') fail(new Error(String(data.what)));
        if (data.type === 'vector' || data.type === 'picks') {
          listeners.abort();
          resolve(data);
        }
      }, options);
      const failed = () => fail(new Error('Mood search could not load. Try again.'));
      worker.addEventListener('error', failed, options);
      worker.addEventListener('messageerror', failed, options);
      try { worker.postMessage({ type: 'encode', request, text, version, exclude, k: 20 }); }
      catch (error) { fail(error); }
    });
  }

  async search(text: string) {
    this.cancel();
    this.run = new AbortController();
    this.request++;
    const { signal } = this.run;
    const status = this.querySelector<HTMLElement>('[role=status]')!;
    this.clearResults();
    if (!validSearch(text)) {
      this.hidden = false;
      status.textContent = 'Try a shorter mood, up to 160 characters and 16 words.';
      return;
    }
    this.setHeading(text.trim());
    this.hidden = false;
    status.textContent = 'Finding books for this mood.';
    this.home?.querySelector<HTMLElement>('#home-title')?.focus();
    try {
      await ready;
      const manifest = await loadManifest();
      const version = settings.version ?? Object.entries(manifest.versions)
        .find(([, entry]) => entry?.default)?.[0];
      if (version !== 'open' && version !== 'goodreads') throw new Error('Choose an available version.');
      const exclude = profile.books.map(book => book.id);
      const encoded = await this.encode(text, version, exclude, signal);
      signal.throwIfAborted();
      if (encoded.type === 'picks' ? encoded.empty : !encoded.vector.some(value => value !== 0)) {
        status.textContent = 'Try other words for this mood.';
        return;
      }
      let picks: Pick[];
      let built: string | null;
      if (encoded.type === 'picks') {
        ({ picks, built } = encoded);
      } else {
        const reply = await requestScore({ type: 'vibe', vector: encoded.vector, k: 20 });
        signal.throwIfAborted();
        if (reply.type !== 'picks') throw new Error('Mood search returned no picks.');
        ({ picks, built } = reply);
      }
      if (!picks.length) {
        status.textContent = 'No books found for this mood.';
        return;
      }
      const request = { kind: 'rows' as const, ids: picks.map(pick => pick.id) };
      const rows = built ? await lookup(request, built) : await lookup(request);
      signal.throwIfAborted();
      this.results = picks.map(({ id }) => {
        const row = rows.get(id);
        if (!row) throw new Error('A book could not be loaded. Try again.');
        return row;
      });
      this.reader = manifest.reader;
      this.appendPage();
    } catch (error) {
      if (!signal.aborted) status.textContent = error instanceof Error ? error.message : 'Mood search failed. Try again.';
    }
  }
}

if (!customElements.get('pustak-vibe')) customElements.define('pustak-vibe', PustakVibe);
