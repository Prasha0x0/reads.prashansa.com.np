import { ready, settings, updateSettings } from './store.ts';
import type { Version } from '../lib/types.ts';

class VersionSwitch extends HTMLElement {
  private listeners = new AbortController();

  connectedCallback() {
    this.listeners.abort();
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    const select = this.querySelector('select')!;
    const sync = () => {
      const version = settings.version;
      select.value = version && Array.from(select.options).some(option => option.value === version)
        ? version : '';
    };
    select.addEventListener('change', () => {
      void updateSettings({ version: (select.value || null) as Version | null }).catch(sync);
    }, { signal });
    document.addEventListener('pustak:settings-changed', sync, { signal });
    void ready.then(sync);
  }

  disconnectedCallback() { this.listeners.abort(); }
}

customElements.define('pustak-version', VersionSwitch);
