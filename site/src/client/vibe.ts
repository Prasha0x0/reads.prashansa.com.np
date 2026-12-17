import '../styles/vibe.css';
import { lookup } from './catalogue.ts';
import { ready, settings, score as requestScore } from './store.ts';
import { loadManifest } from '../lib/manifest.ts';
import type { Pick, Version } from '../lib/types.ts';

export class PustakVibe extends HTMLElement {
  private run?: AbortController;
  private lifetime?: AbortController;
  private encoder?: Worker;

  connectedCallback() {
    this.lifetime = new AbortController();
    const { signal } = this.lifetime;
    this.querySelector('button')!.addEventListener('click', () => {
      this.restore();
      document.querySelector<HTMLInputElement>('#book-search')?.focus();
    }, { signal });
    document.addEventListener('pustak:settings-changed', () => this.restore(), { signal });
    document.addEventListener('pustak:reset-picks', () => this.restore(), { signal });
    document.addEventListener('pustak:clearing', () => {
      this.restore();
      this.encoder?.terminate();
      this.encoder = undefined;
    }, { signal });
    document.querySelector('#book-search')?.addEventListener('input', () => this.restore(), { signal });
  }

  private restore() {
    this.run?.abort();
    this.hidden = true;
    const personal = document.querySelector<HTMLElement>('[data-personal-picks]');
    if (personal) personal.hidden = false;
  }

  disconnectedCallback() {
    this.lifetime?.abort();
    this.restore();
    this.encoder?.terminate();
    this.encoder = undefined;
  }

  private encode(text: string, version: Version, signal: AbortSignal): Promise<Float32Array> {
    signal.throwIfAborted();
    const worker = this.encoder ??= new Worker(new URL('../workers/query.ts', import.meta.url), { type: 'module' });
    return new Promise((resolve, reject) => {
      const listeners = new AbortController();
      const options = { signal: listeners.signal };
      const fail = (error: unknown) => {
        listeners.abort();
        worker.terminate();
        this.encoder = undefined;
        reject(error);
      };
      signal.addEventListener('abort', () => fail(signal.reason), options);
      worker.addEventListener('message', ({ data }) => {
        if (data?.type === 'error') fail(new Error(String(data.what)));
        if (data?.type === 'vector') {
          listeners.abort();
          resolve(data.vector);
        }
      }, options);
      const failed = () => fail(new Error('Mood search could not load. Try again.'));
      worker.addEventListener('error', failed, options);
      worker.addEventListener('messageerror', failed, options);
      try { worker.postMessage({ type: 'encode', text, version }); }
      catch (error) { fail(error); }
    });
  }

  async search(text: string) {
    this.run?.abort();
    this.run = new AbortController();
    const { signal } = this.run;
    const status = this.querySelector<HTMLElement>('[role=status]')!;
    const list = this.querySelector('ol')!;
    list.replaceChildren();
    document.querySelector<HTMLElement>('[data-personal-picks]')!.hidden = true;
    this.hidden = false;
    status.textContent = 'Finding books for this mood.';
    status.focus();
    try {
      await ready;
      const version = settings.version ?? Object.entries((await loadManifest()).versions)
        .find(([, entry]) => entry?.default)?.[0];
      if (version !== 'open' && version !== 'goodreads') throw new Error('Choose an available version.');
      const vector = await this.encode(text, version, signal);
      signal.throwIfAborted();
      if (!vector.some(value => value !== 0)) {
        status.textContent = 'Try other words for this mood.';
        return;
      }
      const reply = await requestScore({ type: 'vibe', vector, k: 20 });
      signal.throwIfAborted();
      if (reply.type !== 'picks') throw new Error('Mood search returned no picks.');
      const picks: Pick[] = reply.picks;
      const request = { kind: 'rows' as const, ids: picks.map(pick => pick.id) };
      const rows = reply.built ? await lookup(request, reply.built) : await lookup(request);
      signal.throwIfAborted();
      const items = document.createDocumentFragment();
      for (const { id } of picks) {
        const row = rows.get(id);
        if (!row) throw new Error('A book could not be loaded. Try again.');
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = `/book/?w=${encodeURIComponent(row.work)}`;
        link.textContent = row.title;
        item.append(link);
        if (row.authors) item.append(`, ${row.authors}`);
        items.append(item);
      }
      list.replaceChildren(items);
      status.textContent = picks.length ? 'Matched by meaning, not by title' : 'No books found for this mood.';
    } catch (error) {
      if (!signal.aborted) status.textContent = error instanceof Error ? error.message : 'Mood search failed. Try again.';
    }
  }
}

if (!customElements.get('pustak-vibe')) customElements.define('pustak-vibe', PustakVibe);
