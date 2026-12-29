import { cardTitle, formatYear } from '../lib/book-display.ts';
import { loadManifest } from '../lib/manifest.ts';
import { lookup } from './catalogue.ts';
import { appendReaderLink } from './reader-link.ts';
import { addBook, profile } from './store.ts';

class Shelves extends HTMLElement {
  private listeners?: AbortController;

  connectedCallback() {
    this.listeners?.abort();
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    // The page policy blocks inline style attributes.
    for (const jacket of this.querySelectorAll<HTMLElement>('[data-ground]')) {
      jacket.style.setProperty('--cover-ground', jacket.dataset.ground ?? '');
    }
    const firstGrid = this.querySelector('.cover-grid');
    if (!firstGrid) return;
    const prioritizeFirstRow = () => {
      const items = Array.from(firstGrid.children);
      const bounds = items.map(item => item.getBoundingClientRect());
      items.forEach((item, i) => {
        const img = item.querySelector('img');
        if (img) img.loading = bounds[i].width && bounds[i].top === bounds[0].top ? 'eager' : 'lazy';
      });
    };
    if (document.querySelector('#film') && !document.documentElement.dataset.shortFilm) {
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          prioritizeFirstRow();
          observer.disconnect();
        }
      });
      observer.observe(firstGrid);
      signal.addEventListener('abort', () => observer.disconnect(), { once: true });
    } else prioritizeFirstRow();

    const pending = new Set<number>();
    this.addEventListener('click', async event => {
      if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element).closest<HTMLAnchorElement>('a[data-shelf-id]');
      if (!link || !this.contains(link)) return;
      const pickMode = document.querySelector('pustak-search')?.getAttribute('mode') === 'pick';
      if (profile.books.length && !pickMode) return;
      event.preventDefault();
      const id = Number(link.dataset.shelfId);
      if (!Number.isSafeInteger(id) || id < 0 || pending.has(id)) return;
      pending.add(id);
      const status = this.querySelector<HTMLElement>('[role=status]');
      try {
        await addBook({ id, rating: 5, shelf: 'read', source: 'pick' });
        if (!signal.aborted) document.getElementById('home-title')?.focus();
      } catch {
        if (status) status.textContent = 'Your book could not be saved. Try it again.';
      } finally { pending.delete(id); }
    }, { signal });
  }

  disconnectedCallback() { this.listeners?.abort(); }
}

class StartingShelves extends HTMLElement {
  private listeners?: AbortController;

  connectedCallback() {
    if (this.dataset.available !== 'true') return;
    const button = this.querySelector('button');
    const status = this.querySelector<HTMLElement>('[role=status]');
    if (!button || !status) return;
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    const load = async () => {
      if (button.disabled || button.hidden) return;
      button.disabled = true;
      status.textContent = 'Loading starting shelves.';
      try {
        const { readCatalogue, bookLink } = await import('./catalogue.ts');
        const result = await readCatalogue({ type: 'shelves' });
        if (result.type !== 'shelves') throw new Error();
        const ids = result.shelves.flatMap(shelf => shelf.books.map(book => book.id));
        const [rows, manifest] = await Promise.all([lookup({ kind: 'rows', ids }), loadManifest()]);
        if (signal.aborted) return;
        const fragment = document.createDocumentFragment();
        for (const [index, shelf] of result.shelves.entries()) {
          const section = document.createElement('section');
          section.className = 'shelf';
          const heading = document.createElement('h3');
          heading.textContent = shelf.title;
          const rule = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = 'How these are chosen';
          const description = document.createElement('p');
          description.textContent = shelf.rule;
          rule.append(summary, description);
          const grid = document.createElement('ul');
          grid.className = 'cover-grid';
          for (const book of shelf.books) {
            const row = rows.get(book.id);
            const item = document.createElement('li');
            const link = bookLink(book);
            if (row) {
              const title = cardTitle(row);
              const image = document.createElement('img');
              image.alt = '';
              image.loading = index ? 'lazy' : 'eager';
              image.fetchPriority = index ? 'low' : 'auto';
              image.dataset.cover = String(row.coverId ?? '');
              image.dataset.title = title;
              image.dataset.author = row.authors;
              const caption = document.createElement('span');
              caption.className = 'cover-caption';
              caption.textContent = title;
              link.setAttribute('aria-label', title);
              link.replaceChildren(image, caption);
              const author = document.createElement('span');
              author.className = 'pick-meta';
              author.textContent = [row.authors || 'Author unknown', formatYear(row.year)]
                .filter(Boolean).join(' · ');
              appendReaderLink(author, manifest.reader, row.work, title);
              item.append(link, author);
            } else item.append(link);
            grid.append(item);
          }
          section.append(heading, grid, rule);
          fragment.append(section);
        }
        this.append(fragment);
        button.hidden = true;
        status.textContent = result.shelves.length ? '' : 'This catalogue has no starting shelves.';
      } catch {
        if (signal.aborted) return;
        status.textContent = 'Shelves could not load.';
        button.textContent = 'Try shelves again';
      } finally { button.disabled = false; }
    };
    button.addEventListener('click', load, { signal });
    for (const name of ['pointerdown', 'keydown', 'click']) {
      window.addEventListener(name, load, { signal, once: true });
    }
  }

  disconnectedCallback() { this.listeners?.abort(); }
}

customElements.define('pustak-shelves', Shelves);
customElements.define('starting-shelves', StartingShelves);
