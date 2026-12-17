import { ready, settings, updateSettings } from './store.ts';

class Sliders extends HTMLElement {
  private listeners = new AbortController();
  private timer?: number;

  connectedCallback() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    const inputs = [...this.querySelectorAll<HTMLInputElement>('input[type=range]')];
    let pending: Partial<Record<'varied' | 'gems', number>> = {};
    const sync = () => {
      for (const input of inputs) {
        const key = input.name as 'varied' | 'gems';
        input.value = String(pending[key] ?? settings[key]);
        this.querySelector('output[for="' + input.id + '"]')!.textContent = `${Math.round(+input.value * 100)}%`;
      }
    };
    for (const input of inputs) input.addEventListener('input', () => {
      pending[input.name as 'varied' | 'gems'] = input.valueAsNumber;
      sync();
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => {
        const patch = pending;
        pending = {};
        void updateSettings(patch);
      }, 120);
    }, { signal });
    document.addEventListener('pustak:clearing', () => {
      clearTimeout(this.timer);
      pending = {};
    }, { signal });
    document.addEventListener('pustak:settings-changed', sync, { signal });
    void ready.then(sync);
  }

  disconnectedCallback() {
    clearTimeout(this.timer);
    this.listeners.abort();
  }
}

customElements.define('pustak-sliders', Sliders);
