class BookSearch extends HTMLElement {
  connectedCallback() {
    const input = this.querySelector('input')!;
    const status = this.querySelector<HTMLElement>('[role=status]')!;
    const list = this.querySelector('ul')!;
    let revision = 0;
    input.addEventListener('input', () => {
      revision++;
      list.replaceChildren();
      list.hidden = true;
      status.textContent = '';
    });
    this.querySelector('form')!.addEventListener('submit', async event => {
      event.preventDefault();
      const query = input.value.trim();
      if (!query) return input.focus();
      const current = ++revision;
      list.replaceChildren();
      list.hidden = true;
      if (this.dataset.available !== 'true') {
        status.textContent = 'Search will open with the first catalogue.';
        return;
      }
      status.textContent = 'Looking for matching titles.';
      try {
        const { readCatalogue, bookLink } = await import('./catalogue.ts');
        const result = await readCatalogue({ type: 'search', query });
        if (current !== revision || result.type !== 'search') return;
        for (const book of result.books) {
          const item = document.createElement('li');
          item.append(bookLink(book));
          list.append(item);
        }
        list.hidden = !result.books.length;
        status.textContent = result.books.length ? 'Matching titles' : 'No matching title. Try a book name.';
      } catch {
        if (current === revision) status.textContent = 'Search could not load. Try again.';
      }
    });
  }
}

customElements.define('book-search', BookSearch);
