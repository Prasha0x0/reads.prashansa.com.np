class StartingShelves extends HTMLElement {
  connectedCallback() {
    if (this.dataset.available !== 'true') return;
    const button = this.querySelector('button')!;
    const status = this.querySelector<HTMLElement>('[role=status]')!;
    const listeners = new AbortController();
    const load = async () => {
      if (button.disabled || !this.isConnected) return;
      listeners.abort();
      button.disabled = true;
      status.textContent = 'Loading starting shelves.';
      try {
        const { readCatalogue, bookLink } = await import('./catalogue.ts');
        const result = await readCatalogue({ type: 'shelves' });
        if (result.type !== 'shelves') throw new Error();
        for (const shelf of result.shelves) {
          const section = document.createElement('section');
          section.className = 'shelf';
          const heading = document.createElement('h3');
          heading.textContent = shelf.title;
          const rule = document.createElement('p');
          rule.textContent = shelf.rule;
          const grid = document.createElement('ul');
          grid.className = 'cover-grid';
          for (const book of shelf.books) {
            const item = document.createElement('li');
            item.append(bookLink(book));
            grid.append(item);
          }
          section.append(heading, rule, grid);
          this.append(section);
        }
        button.hidden = true;
        status.textContent = result.shelves.length ? '' : 'This catalogue has no starting shelves.';
      } catch {
        status.textContent = 'Shelves could not load.';
        button.textContent = 'Try shelves again';
        button.disabled = false;
      }
    };
    button.addEventListener('click', load);
    for (const event of ['pointerdown', 'keydown', 'click']) {
      window.addEventListener(event, () => void load(), { signal: listeners.signal, passive: true });
    }
  }
}

customElements.define('starting-shelves', StartingShelves);
