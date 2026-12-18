import { addBook, profile, ready, removeBook, summary } from './store.ts';
import type { CatalogueRow } from '../lib/types.ts';

class ProfileList extends HTMLElement {
  private listeners = new AbortController();
  private revision = 0;
  private rows = new Map<number, CatalogueRow>();
  private interacted = false;

  connectedCallback() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    const message = this.querySelector<HTMLElement>('[data-summary]')!;
    const unmatched = this.querySelector<HTMLElement>('[data-unmatched]')!;
    const list = this.querySelector<HTMLElement>('[data-books]')!;
    const details = list.closest('details')!;
    const count = details.querySelector('summary')!;
    const render = async () => {
      const revision = ++this.revision;
      count.textContent = `Your books (${profile.books.length})`;
      message.textContent = summary
        ? `matched ${summary.matched} of ${summary.matched + summary.unmatched.length} books` : '';
      if (summary?.unmatched.length) {
        let group = unmatched.querySelector('details');
        if (!group) {
          group = document.createElement('details');
          group.open = Boolean(this.closest('[data-managing]'));
          group.append(document.createElement('summary'), document.createElement('ul'));
          unmatched.append(group);
        }
        group.querySelector('summary')!.textContent = `Unmatched books (${summary.unmatched.length})`;
        const items = document.createDocumentFragment();
        for (const row of summary.unmatched) {
          const item = document.createElement('li');
          item.dir = 'auto';
          item.textContent = [row.title, row.author, row.reason].filter(Boolean).join(' / ');
          items.append(item);
        }
        group.querySelector('ul')!.replaceChildren(items);
      } else unmatched.replaceChildren();
      if (!details.open || !this.interacted || !profile.books.length) {
        list.replaceChildren();
        return;
      }
      try {
        const missing = profile.books.filter(book => !this.rows.has(book.id)).map(book => book.id);
        if (missing.length) {
          const { getRows } = await import('../lib/catalogue.ts');
          for (const [id, row] of await getRows(missing)) this.rows.set(id, row);
        }
        if (this.revision !== revision) return;
        const fragment = document.createDocumentFragment();
        const focus = document.activeElement as HTMLElement | null;
        const focusId = focus?.closest<HTMLElement>('[data-id]')?.dataset.id;
        for (const book of profile.books) {
          const row = this.rows.get(book.id);
          const title = row?.title || `Book ${book.id}`;
          const item = document.createElement('li');
          item.dataset.id = String(book.id);
          const name = document.createElement('span');
          name.dir = 'auto';
          name.textContent = row?.authors ? `${title}, ${row.authors}` : title;
          const rating = document.createElement('select');
          rating.setAttribute('aria-label', `Rating for ${title}`);
          for (let value = 0; value <= 5; value++) {
            rating.add(new Option(value ? `${value} / 5` : 'Unrated', String(value)));
          }
          rating.value = String(book.rating);
          rating.onchange = () => void addBook({ ...book, rating: Number(rating.value) });
          const button = document.createElement('button');
          button.textContent = 'Remove';
          button.setAttribute('aria-label', `Remove ${title}`);
          button.onclick = () => {
            (item.nextElementSibling?.querySelector('button') ?? count).focus();
            void removeBook(book.id);
          };
          item.append(name, rating, button);
          fragment.append(item);
        }
        list.replaceChildren(fragment);
        if (focusId && (focus?.tagName === 'SELECT' || focus?.tagName === 'BUTTON')) {
          list.querySelector<HTMLElement>(`[data-id="${Number(focusId)}"] ${focus.tagName}`)?.focus();
        }
      } catch {
        if (revision !== this.revision) return;
        const retry = document.createElement('button');
        retry.textContent = 'Retry loading your books';
        retry.onclick = () => void render();
        list.replaceChildren(retry);
      }
    };
    details.addEventListener('toggle', () => {
      this.interacted = true;
      void render();
    }, { signal });
    document.addEventListener('pustak:profile-changed', () => void render(), { signal });
    void ready.then(render);
  }

  disconnectedCallback() { this.revision++; this.listeners.abort(); }
}

customElements.define('pustak-profile', ProfileList);
