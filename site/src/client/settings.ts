import { clearAll, exportJSON, ready, settings, storageMode, updateSettings } from './store.ts';
import type { Settings } from '../lib/types.ts';

class ReaderSettings extends HTMLElement {
  private listeners = new AbortController();

  connectedCallback() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    const external = this.querySelector('input')!;
    const theme = this.querySelector('select')!;
    const status = this.querySelector<HTMLElement>('[role=status]')!;
    const confirm = this.querySelector<HTMLElement>('[data-confirm]')!;
    const remove = this.querySelector<HTMLButtonElement>('[data-remove]')!;
    const notice = this.querySelector<HTMLElement>('[data-mode]')!;
    const sync = () => {
      external.checked = settings.noExternal;
      external.disabled = false;
      theme.value = settings.theme;
      notice.textContent = storageMode === 'memory'
        ? 'Storage is unavailable. Your library stays in memory for this visit. Export it to keep a copy.' : '';
    };
    void ready.then(sync);
    for (const name of ['settings-changed', 'storage-mode']) {
      document.addEventListener(`pustak:${name}`, sync, { signal });
    }
    external.onchange = () => void updateSettings({ noExternal: external.checked });
    theme.onchange = () => void updateSettings({ theme: theme.value as Settings['theme'] });
    this.querySelector<HTMLButtonElement>('[data-export]')!.onclick = async () => {
      try {
        await ready;
        const url = URL.createObjectURL(new Blob([await exportJSON()], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'pustak-library.json';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch { status.textContent = 'Your data could not be exported.'; }
    };
    remove.onclick = () => {
      confirm.hidden = false;
      confirm.querySelector('button')!.focus();
    };
    const close = () => { confirm.hidden = true; remove.focus(); };
    confirm.querySelector<HTMLButtonElement>('[data-cancel]')!.onclick = close;
    confirm.querySelector<HTMLButtonElement>('[data-delete]')!.onclick = async () => {
      try {
        await clearAll();
        close();
        status.textContent = 'Your library and settings have been deleted.';
      } catch {
        status.textContent = 'The browser could not delete all saved data. Close other Pustak tabs and try again, or clear this site in your browser settings.';
      }
    };
  }

  disconnectedCallback() { this.listeners.abort(); }
}

customElements.define('pustak-settings', ReaderSettings);
