import { ready, settings, updateSettings } from './store.ts';
import type { Version } from '../lib/types.ts';

class VersionSwitch extends HTMLElement {
  private listeners = new AbortController();

  connectedCallback() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    const select = this.querySelector('select')!;
    const header = document.querySelector('header .settings');
    // Replace the static header placeholder with the build's version choices.
    if (header && this.parentElement !== header) {
      header.querySelector('label[for=version]')?.remove();
      header.querySelector('#version')?.remove();
      header.querySelector('a[href="/about/#versions"]')?.remove();
      header.prepend(this);
      return;
    }
    const sync = () => { select.value = settings.version ?? ''; };
    document.addEventListener('pustak:settings-changed', sync, { signal });
    select.addEventListener('change', () => {
      void updateSettings({ version: (select.value || null) as Version | null });
    }, { signal });
    void ready.then(sync);
  }

  disconnectedCallback() { this.listeners.abort(); }
}

customElements.define('pustak-version', VersionSwitch);
