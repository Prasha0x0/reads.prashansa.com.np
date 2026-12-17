class PickFew extends HTMLElement {
  private listeners = new AbortController();

  connectedCallback() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    const search = document.querySelector<HTMLElement>('pustak-search');
    const button = this.querySelector('button')!;
    if (!search) return;
    const setMode = (pick: boolean) => {
      search.dataset.mode = pick ? 'pick' : 'search';
      search.setAttribute('mode', search.dataset.mode);
      button.setAttribute('aria-pressed', String(pick));
    };
    button.onclick = () => {
      setMode(search.dataset.mode !== 'pick');
      search.querySelector<HTMLInputElement>('input')?.focus();
    };
    document.addEventListener('pustak:open-book', event => {
      if (search.dataset.mode !== 'pick') return;
      const id = (event as CustomEvent<{ id: number }>).detail?.id;
      if (!Number.isSafeInteger(id) || id < 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void import('./store.ts').then(store => store.addBook({
        id, rating: 0, shelf: 'read', source: 'pick',
      }));
      search.querySelector<HTMLInputElement>('input')?.focus();
    }, { capture: true, signal });
    document.addEventListener('pustak:clearing', () => setMode(false), { signal });
  }

  disconnectedCallback() { this.listeners.abort(); }
}

customElements.define('pustak-pick-few', PickFew);
