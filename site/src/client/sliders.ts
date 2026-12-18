import { ready, settings, updateSettings } from './store.ts';

type Axis = 'varied' | 'gems';

function choice(axis: Axis, value: number) {
  const [left, right] = axis === 'gems' ? ['Familiar', 'Hidden gems'] : ['Focused', 'Varied'];
  if (value === 0) return left;
  if (value === 1) return right;
  if (value === .5) return `Balanced between ${left.toLowerCase()} and ${right.toLowerCase()}`;
  const endpoint = (value < .5 ? left : right).toLowerCase();
  return `${value <= .25 || value >= .75 ? 'Mostly' : 'Leaning toward'} ${endpoint}`;
}

class Sliders extends HTMLElement {
  private listeners = new AbortController();
  private timer?: number;

  connectedCallback() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    const inputs = [...this.querySelectorAll<HTMLInputElement>('input[type=range]')];
    let pending: Partial<Record<Axis, number>> = {};
    const sync = () => {
      for (const input of inputs) {
        const key = input.name as Axis;
        const value = pending[key] ?? settings[key];
        input.value = String(value);
        input.setAttribute('aria-valuetext', choice(key, value));
        this.querySelector(`output[for="${input.id}"]`)!.textContent = `${Math.round(value * 100)}%`;
      }
    };
    for (const input of inputs) input.addEventListener('input', () => {
      pending[input.name as Axis] = input.valueAsNumber;
      sync();
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => {
        const patch = pending;
        pending = {};
        void updateSettings(patch).catch(sync);
      }, 120);
    }, { signal });
    document.addEventListener('pustak:clearing', () => {
      clearTimeout(this.timer);
      pending = {};
      void import('../lib/pick-preferences.ts').then(module => module.saveFilters(null)).catch(() => {});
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
