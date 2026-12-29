import { bookLink, lookup } from './catalogue.ts';
import type { CatalogueRow } from '../lib/types.ts';
import type { SearchReply } from '../workers/search.ts';
import type { PustakVibe } from './vibe.ts';

import { searchLimit, validSearch } from '../lib/search-input.ts';

let nextId = 0;

class PustakSearch extends HTMLElement {
  private lifetime?: AbortController;

  connectedCallback() {
    this.lifetime?.abort();
    const lifetime = new AbortController();
    this.lifetime = lifetime;
    const { signal } = lifetime;
    const prefix = `book-search-${++nextId}`;
    if (!this.querySelector('form')) {
      this.innerHTML = `<form role="search"><label>Search by book or mood</label>
        <div class="find-row"><input type="search" autocomplete="off"><button>Search</button></div>
        </form><p role="status"></p><ul hidden></ul>`;
    }
    const input = this.querySelector('input')!;
    input.maxLength = searchLimit;
    const list = this.querySelector('ul')!;
    const status = this.querySelector<HTMLElement>('[role=status]')!;
    const mood = this.hasAttribute('data-mood');
    input.id ||= prefix;
    this.querySelector('label')!.htmlFor = input.id;
    list.id = `${prefix}-list`;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Search suggestions');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');

    const actions = document.createElement('div');
    actions.className = 'actions';
    const selected = document.createElement('strong');
    const add = document.createElement('button');
    add.type = 'button';
    add.textContent = 'Add to my books';
    actions.append(selected, add);
    actions.hidden = true;
    this.append(actions);
    signal.addEventListener('abort', () => actions.remove(), { once: true });

    let matches: CatalogueRow[] = [];
    let active = -1;
    let chosen: CatalogueRow | undefined;
    let worker: Worker | undefined;
    let awaitingHits = false;
    const stopWorker = () => {
      worker?.terminate();
      worker = undefined;
      awaitingHits = false;
    };
    signal.addEventListener('abort', stopWorker, { once: true });
    let revision = 0;
    let searching = false;
    let timer: number | undefined;
    let partial = '';
    let offer = false;

    function close() {
      clearTimeout(timer);
      // A synchronous fuzzy traversal cannot receive a cancel message until it returns.
      // This worker belongs to this field, so cancelling it leaves catalogue lookups alone.
      if (awaitingHits) stopWorker();
      searching = false;
      revision++;
      active = -1;
      matches = [];
      offer = false;
      list.hidden = true;
      list.replaceChildren();
      input.removeAttribute('aria-activedescendant');
      input.setAttribute('aria-expanded', 'false');
    }

    const choose = (index: number) => {
      if (offer && index === matches.length) {
        const text = input.value.trim();
        close();
        const ticket = revision;
        status.textContent = '';
        void import('./vibe.ts').then(() => {
          if (!signal.aborted && revision === ticket && input.value.trim() === text) {
            document.querySelector<PustakVibe>('pustak-vibe')?.search(text);
          }
        }).catch(() => { status.textContent = 'Mood search could not open. Try again.'; });
        return;
      }
      const row = matches[index];
      if (!row) return;
      close();
      input.value = row.title;
      status.textContent = '';

      if (this.dataset.mode === 'pick') {
        const selection = new CustomEvent('pustak:open-book', {
          bubbles: true, cancelable: true, detail: { id: row.id },
        });
        if (!this.dispatchEvent(selection)) {
          chosen = undefined;
          actions.hidden = true;
          input.select();
          return;
        }
      }

      chosen = row;
      selected.textContent = row.title;
      const open = bookLink(row);
      open.textContent = 'Open';
      actions.replaceChildren(selected, add, open);
      actions.hidden = false;
      add.disabled = false;
      add.focus();
    };

    function highlight(index: number) {
      active = index;
      Array.from(list.children).forEach((item, i) => {
        item.setAttribute('aria-selected', String(i === active));
      });
      const item = list.children[active];
      if (item) {
        input.setAttribute('aria-activedescendant', item.id);
        item.scrollIntoView({ block: 'nearest' });
      } else input.removeAttribute('aria-activedescendant');
    }

    function ask() {
      if (!worker || awaitingHits) return;
      awaitingHits = true;
      worker?.postMessage({ type: 'query', q: input.value.trim(), limit: 12 });
    }

    async function receive({ data }: MessageEvent<SearchReply>) {
      if (!searching || signal.aborted) return;
      if (data.type === 'ready') {
        if (data.level === 'full') partial = '';
        ask();
        return;
      }
      if (data.type === 'error') {
        if (data.partial) partial = data.what;
        status.textContent = data.what;
        return;
      }
      if (data.type !== 'results' || data.q !== input.value.trim()) return;
      awaitingHits = false;
      const current = ++revision;
      try {
        const ids = data.hits.map(hit => hit.id);
        const rows = ids.length ? await lookup({ kind: 'rows', ids }) : new Map<number, CatalogueRow>();
        if (signal.aborted || current !== revision) return;
        const activeId = matches[active]?.id;
        matches = ids.flatMap(id => rows.get(id) ?? []);
        const words = data.q.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
        offer = mood && !matches.some(row => {
          const title = row.title.normalize('NFKC').toLowerCase();
          return words.length > 0 && words.every(word => title.includes(word));
        });
        const labels = matches.map(row => [row.title, row.authors, row.year].filter(Boolean).join(' · '));
        if (offer) labels.push('Find books in this mood');
        list.replaceChildren(...labels.map((label, index) => {
          const option = document.createElement('li');
          option.id = `${prefix}-option-${index}`;
          option.dataset.index = String(index);
          option.setAttribute('role', 'option');
          option.textContent = label;
          return option;
        }));
        list.hidden = labels.length === 0;
        input.setAttribute('aria-expanded', String(!list.hidden));
        highlight(matches.findIndex(book => book.id === activeId));
        const result = matches.length ? `${matches.length} matching books.` : 'No matching title.';
        status.textContent = [result, partial].filter(Boolean).join(' ');
      } catch {
        if (current === revision) status.textContent = 'Matching books could not load. Try again.';
      }
    }

    const search = () => {
      close();
      chosen = undefined;
      actions.hidden = true;
      status.textContent = '';
      if (!input.value.trim()) return;
      if (!validSearch(input.value)) {
        status.textContent = 'Try a shorter title or mood, up to 160 characters and 16 words.';
        return;
      }
      if (this.dataset.available === 'false') {
        status.textContent = 'Search will open with the first catalogue.';
        return;
      }
      timer = window.setTimeout(start, 120);
    };
    const start = () => {
      if (signal.aborted) return;
      searching = true;
      try {
        if (!worker) {
          worker = new Worker(new URL('../workers/search.ts', import.meta.url), { type: 'module' });
          worker.addEventListener('message', receive, { signal });
          worker.addEventListener('error', () => {
            close();
            stopWorker();
            status.textContent = 'Search could not load. Try again.';
          }, { signal });
        }
        status.textContent = 'Looking for matching titles.';
        worker.postMessage({ type: 'init' });
      } catch {
        status.textContent = 'Search could not open. Try again.';
      }
    };

    input.addEventListener('input', search, { signal });
    this.querySelector('form')!.addEventListener('submit', event => {
      event.preventDefault();
      if (!input.value.trim()) {
        close();
        status.textContent = 'Enter a book title or describe a mood.';
        input.focus();
        return;
      }
      if (list.childElementCount) choose(active < 0 ? 0 : active);
      else search();
    }, { signal });
    input.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        status.textContent = '';
      } else if (list.childElementCount && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        const count = list.childElementCount;
        const step = event.key === 'ArrowDown' ? 1 : -1;
        highlight(active < 0 && step < 0 ? count - 1 : (active + step + count) % count);
      }
    }, { signal });
    list.addEventListener('mousedown', event => event.preventDefault(), { signal });
    list.addEventListener('click', event => {
      const item = (event.target as Element).closest<HTMLElement>('[role=option]');
      if (item) choose(Number(item.dataset.index));
    }, { signal });
    this.addEventListener('focusout', event => {
      if (!this.contains(event.relatedTarget as Node | null)) close();
    }, { signal });
    add.addEventListener('click', async () => {
      const row = chosen;
      if (!row) return;
      add.disabled = true;
      try {
        const { setBookShelf } = await import('./store.ts');
        await setBookShelf(row.id, 'read', true);
        if (chosen === row) status.textContent = `${row.title} is in your books.`;
      } catch {
        if (chosen === row) {
          status.textContent = 'Your book could not be saved. Try again.';
          add.disabled = false;
        }
      }
    }, { signal });
    close();
  }

  disconnectedCallback() { this.lifetime?.abort(); }
}

customElements.define('pustak-search', PustakSearch);
customElements.define('book-search', class extends PustakSearch {});
