import '../styles/vibe.css';
import { getRows } from '../lib/catalogue.ts';
import type { Pick, Version } from '../lib/types.ts';

type SearchInput = HTMLInputElement | HTMLTextAreaElement;

// The store owns the worker and serializes scoring requests. Scorer replies have no request id.
export interface VibeStore {
  selectedVersion(): Promise<Version>;
  withScorer<T>(version: Version, run: (worker: Worker) => Promise<T>): Promise<T>;
}

function workerReply<T>(
  worker: Worker,
  request: object,
  read: (data: MessageEvent['data']) => T | undefined,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      worker.removeEventListener('message', message);
      worker.removeEventListener('error', failed);
      worker.removeEventListener('messageerror', failed);
    };
    const failed = () => {
      cleanup();
      reject(new Error('The search worker stopped. Try again.'));
    };
    const message = ({ data }: MessageEvent) => {
      if (data?.type === 'error') {
        cleanup();
        reject(new Error(String(data.what)));
        return;
      }
      const result = read(data);
      if (result !== undefined) {
        cleanup();
        resolve(result);
      }
    };
    worker.addEventListener('message', message);
    worker.addEventListener('error', failed);
    worker.addEventListener('messageerror', failed);
    try {
      worker.postMessage(request);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export class PustakVibe extends HTMLElement {
  private input?: SearchInput;
  private store?: VibeStore;
  private encoder?: Worker;
  private generation = 0;
  private busy = false;
  private offer = document.createElement('button');
  private status = document.createElement('p');
  private list = document.createElement('ol');

  connectedCallback() {
    this.offer.type = 'button';
    this.offer.textContent = 'Find books in this mood';
    this.offer.hidden = true;
    this.status.setAttribute('role', 'status');
    this.replaceChildren(this.offer, this.status, this.list);
    this.offer.addEventListener('click', this.submitMood);
    document.addEventListener('pustak:settings-changed', this.settingsChanged);
    this.input?.addEventListener('input', this.edited);
  }

  disconnectedCallback() {
    this.generation++;
    this.offer.removeEventListener('click', this.submitMood);
    this.input?.removeEventListener('input', this.edited);
    document.removeEventListener('pustak:settings-changed', this.settingsChanged);
    this.encoder?.terminate();
    this.encoder = undefined;
    this.busy = false;
    this.offer.disabled = false;
  }

  bind(input: SearchInput, store: VibeStore) {
    this.input?.removeEventListener('input', this.edited);
    this.input = input;
    this.store = store;
    input.addEventListener('input', this.edited);
    this.edited();
  }

  // Call with the query attached to the title search result, including an empty result.
  titleMatches(query: string, hasTitleMatch: boolean) {
    if (query.trim() !== this.input?.value.trim()) return;
    this.offer.hidden = !query.trim() || hasTitleMatch;
  }

  private edited = () => {
    this.generation++;
    this.input?.classList.toggle('pustak-devanagari-input', /[\u0900-\u097f]/u.test(this.input.value));
    this.offer.hidden = true;
    this.status.textContent = '';
    this.list.replaceChildren();
  };

  private settingsChanged = () => {
    this.generation++;
    this.status.textContent = '';
    this.list.replaceChildren();
  };

  private submitMood = async () => {
    const text = this.input?.value.trim();
    if (!text || !this.store || this.busy || this.offer.hidden) return;
    const generation = ++this.generation;
    this.busy = this.offer.disabled = true;
    this.status.textContent = 'Finding books for this mood.';
    try {
      const version = await this.store.selectedVersion();
      if (this.generation !== generation) return;
      this.encoder ??= new Worker(new URL('../workers/query.ts', import.meta.url), { type: 'module' });
      const vector = await workerReply<Float32Array>(
        this.encoder, { type: 'encode', text, version },
        data => data.type === 'vector' ? data.vector : undefined,
      );
      if (this.generation !== generation) return;
      if (!vector.some(value => value !== 0)) {
        this.list.replaceChildren();
        this.status.textContent = 'Try other words for this mood.';
        return;
      }
      const picks = await this.store.withScorer(version, worker => workerReply<Pick[]>(
        worker, { type: 'vibe', vector, k: 20 },
        data => data.type === 'picks' ? data.picks : undefined,
      ));
      if (this.generation !== generation) return;
      const rows = await getRows(picks.map(pick => pick.id));
      if (this.generation !== generation) return;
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
      this.list.replaceChildren(items);
      this.status.textContent = picks.length ? 'Matched by meaning, not by title' : 'No books found for this mood.';
    } catch (error) {
      if (this.generation === generation) {
        this.status.textContent = error instanceof Error ? error.message : 'Mood search failed. Try again.';
      }
    } finally {
      if (this.isConnected) this.busy = this.offer.disabled = false;
    }
  };
}

if (!customElements.get('pustak-vibe')) customElements.define('pustak-vibe', PustakVibe);
