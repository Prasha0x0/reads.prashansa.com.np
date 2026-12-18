import { lookup } from './catalogue.ts';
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
    const links = [...this.querySelectorAll<HTMLAnchorElement>('a[data-shelf-id]')];
    if (!links.length) return;
    const firstShelf = this.querySelector('.shelf');

    const hydrate = async () => {
      for (const name of ['pointerdown', 'keydown', 'click', 'change']) {
        window.removeEventListener(name, hydrate, true);
      }
      try {
        const ids = [...new Set(links.map(link => Number(link.dataset.shelfId)))];
        const rows = await lookup({ kind: 'rows', ids });
        if (signal.aborted) return;
        for (const link of links) {
          const row = rows.get(Number(link.dataset.shelfId));
          const frame = link.querySelector<HTMLElement>('.jacket');
          if (!row || !frame) continue;
          const img = frame.querySelector('img') ?? document.createElement('img');
          img.alt = '';
          img.loading = 'eager';
          img.fetchPriority = link.closest('.shelf') === firstShelf ? 'auto' : 'low';
          img.dataset.title = row.title || 'Untitled book';
          img.dataset.author = row.authors || 'Author unknown';
          const cover = String(row.coverId ?? '');
          if (img.dataset.cover !== cover) img.dataset.cover = cover;
          if (!img.parentNode) frame.append(img);
        }
      } catch {
        // The build includes the first six catalogue rows on each shelf.
      }
    };
    for (const name of ['pointerdown', 'keydown', 'click', 'change']) {
      window.addEventListener(name, hydrate, { capture: true, signal });
    }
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
        const rows = await lookup({ kind: 'rows', ids });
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
              const image = document.createElement('img');
              image.alt = '';
              image.loading = 'eager';
              image.fetchPriority = index ? 'low' : 'auto';
              image.dataset.cover = String(row.coverId ?? '');
              image.dataset.title = row.title;
              image.dataset.author = row.authors;
              const title = document.createElement('span');
              title.className = 'cover-caption';
              title.textContent = row.title;
              link.replaceChildren(image, title);
              const author = document.createElement('span');
              author.className = 'pick-meta';
              author.textContent = row.authors || 'Author unknown';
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
