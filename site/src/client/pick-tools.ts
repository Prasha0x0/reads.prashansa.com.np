import { createManifestClient } from '../lib/manifest.ts';
import { catalogueFacets } from '../lib/catalogue-facets.ts';
import {
  candidateMask, emptyFilters, facetOptions, facets, hasFilters, languageName,
  type Facet, type Filters,
} from '../lib/pick-facets.ts';
import { savedFilters, saveFilters } from '../lib/pick-preferences.ts';
import { validWork } from '../lib/shortlist.ts';
import type { ShareBook } from './share-picks.ts';
import { latest, profile, refreshPicks } from './store.ts';
import './pick-tools.css';

const legends = { language: 'Available edition language', year: 'Year', genre: 'Genre' };
const label = (key: Facet, value: string) => key === 'language' ? languageName(value) : value;

export function mountPickTools(sliders: HTMLElement, signal: AbortSignal, books: () => ShareBook[]) {
  const groups = document.createElement('section');
  groups.className = 'facet-groups';
  const tools = document.createElement('div');
  tools.className = 'pick-tools';
  const count = document.createElement('span');
  count.setAttribute('role', 'status');
  count.dataset.filterCount = '';
  const chips = document.createElement('span');
  const clear = document.createElement('button');
  clear.textContent = 'Clear filters';
  const share = document.createElement('button');
  share.textContent = 'Share a list';
  share.setAttribute('aria-haspopup', 'dialog');
  clear.hidden = share.hidden = true;
  const error = document.createElement('span');
  error.setAttribute('role', 'status');
  tools.append(count, chips, clear, share, error);
  sliders.append(groups);
  sliders.after(tools);

  const client = createManifestClient();
  let filters = emptyFilters();
  let revision = 0;
  let writing = false;
  const ready = savedFilters().then(saved => { filters = saved; });
  const adjust = document.querySelector<HTMLButtonElement>('button[aria-controls="pick-adjustments"]');
  const range = sliders.querySelector<HTMLInputElement>('input[type=range]')!;
  const panelVisible = () => range.getClientRects().length > 0 && getComputedStyle(range).visibility === 'visible';

  function focusControl(key?: string, value?: string) {
    if (panelVisible()) {
      const control = Array.from(groups.querySelectorAll('input'))
        .find(input => input.name === key && input.value === value);
      (control ?? range).focus();
    } else adjust?.focus();
  }

  async function change(next: Filters, key?: Facet, value?: string) {
    if (writing) return;
    writing = true;
    groups.inert = chips.inert = clear.disabled = true;
    try {
      await saveFilters(next);
      if (signal.aborted) return;
      filters = next;
      if (latest) refreshPicks(latest.req);
      await render();
    } catch {
      await render();
      error.textContent = 'Your filters could not be saved. Try again.';
    } finally {
      writing = false;
      groups.inert = chips.inert = clear.disabled = false;
      if (!signal.aborted) focusControl(key, value);
    }
  }

  function toggle(key: Facet, value: string) {
    const values = filters[key];
    void change({ ...filters, [key]: values.includes(value)
      ? values.filter(item => item !== value) : [...values, value] }, key, value);
  }

  async function render() {
    const ticket = ++revision;
    const current = () => ticket === revision && !signal.aborted;
    await ready;
    if (!current()) return;
    const result = latest;
    share.hidden = !result || !books().some(book => validWork(book.work));
    clear.hidden = !hasFilters(filters);
    chips.replaceChildren();
    for (const key of facets) for (const value of filters[key]) {
      const button = document.createElement('button');
      button.textContent = `${label(key, value)} ×`;
      button.setAttribute('aria-label', `Remove ${legends[key]} filter ${label(key, value)}`);
      button.onclick = () => toggle(key, value);
      chips.append(button);
    }
    if (!result) { count.textContent = ''; return; }
    try {
      const manifest = await client.loadManifest();
      if (!current()) return;
      if (result.built && manifest.built !== result.built) throw Error('Catalogue changed');
      const n = manifest.catalogue.n;
      const excluded = new Set(profile.books.map(book => book.id).filter(id => id >= 0 && id < n));
      const visible = panelVisible();
      let matches = n - excluded.size;
      if (visible || hasFilters(filters)) {
        const rows = await catalogueFacets(manifest);
        if (!current()) return;
        const mask = candidateMask(n, rows, filters);
        if (mask) matches = rows.reduce((sum, row) => sum + Number(mask[row.id] && !excluded.has(row.id)), 0);
        if (visible) {
          const options = facetOptions(rows, excluded);
          const focused = groups.contains(document.activeElement) ? document.activeElement as HTMLInputElement : null;
          groups.replaceChildren();
          for (const key of facets) {
            const fieldset = document.createElement('fieldset');
            const legend = document.createElement('legend');
            legend.textContent = legends[key];
            fieldset.append(legend);
            for (const value of new Set([...options[key], ...filters[key]])) {
              const input = document.createElement('input');
              input.type = 'checkbox';
              input.name = key;
              input.value = value;
              input.checked = filters[key].includes(value);
              input.onchange = () => toggle(key, value);
              const wrapper = document.createElement('label');
              wrapper.append(input, label(key, value));
              fieldset.append(wrapper);
            }
            groups.append(fieldset);
          }
          if (focused) focusControl(focused.name, focused.value);
        }
      }
      count.textContent = matches === 0 && hasFilters(filters)
        ? '0 results. No books match these filters.'
        : `${matches.toLocaleString('en')} ${matches === 1 ? 'result' : 'results'}`;
      error.textContent = '';
    } catch {
      if (current()) {
        count.textContent = '';
        error.textContent = 'Filter details could not load.';
      }
    }
  }

  clear.onclick = () => void change(emptyFilters());
  share.onclick = async () => {
    share.disabled = true;
    try {
      const { chooseList } = await import('./share-picks.ts');
      if (!signal.aborted) chooseList(books(), share, signal);
    } catch { error.textContent = 'The shortlist could not open. Try again.'; }
    finally { share.disabled = false; }
  };

  let visible = panelVisible();
  const observer = new ResizeObserver(() => {
    const next = panelVisible();
    if (next === visible) return;
    visible = next;
    void render();
  });
  observer.observe(range);
  signal.addEventListener('abort', () => {
    observer.disconnect();
    groups.remove();
    tools.remove();
  }, { once: true });
  document.addEventListener('pustak:reset-picks', () => {
    revision++;
    share.hidden = true;
    count.textContent = '';
  }, { signal });
  document.addEventListener('pustak:clearing', () => {
    revision++;
    filters = emptyFilters();
    chips.replaceChildren();
    groups.replaceChildren();
    clear.hidden = share.hidden = true;
  }, { signal });
  return render;
}
