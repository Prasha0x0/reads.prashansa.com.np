import { createManifestClient } from '../lib/manifest.ts';
import { catalogueFacets } from '../lib/catalogue-facets.ts';
import {
  candidateMask, emptyFilters, facetKey, facetOptions, facets, hasFilters, languageName, readFilters,
  type Facet, type Filters,
} from '../lib/pick-facets.ts';
import { savedFilters, saveFilters } from '../lib/pick-preferences.ts';
import { validWork } from '../lib/shortlist.ts';
import type { ShareBook } from './share-picks.ts';
import { latest, profile, refreshPicks } from './store.ts';
import './pick-tools.css';

const legends = { language: 'Available edition language', year: 'Year', genre: 'Genre' };

function button(text: string) {
  const node = document.createElement('button');
  node.type = 'button';
  node.textContent = text;
  return node;
}

export function mountPickTools(sliders: HTMLElement, signal: AbortSignal, books: () => ShareBook[]) {
  const tools = sliders.parentElement!.querySelector<HTMLElement>('.pick-tools')!;
  const views = tools.querySelector<HTMLElement>('.pick-views')!;
  const groups = document.createElement('section');
  groups.className = 'facet-groups';
  groups.id = 'pick-filters';
  groups.hidden = true;
  const disclosure = button('Filters');
  disclosure.setAttribute('aria-controls', groups.id);
  disclosure.setAttribute('aria-expanded', 'false');

  const count = document.createElement('span');
  count.setAttribute('role', 'status');
  count.dataset.filterCount = '';
  const chips = document.createElement('div');
  chips.className = 'filter-chips';
  const clear = button('Clear filters');
  const share = button('Share a list');
  share.setAttribute('aria-haspopup', 'dialog');
  clear.hidden = share.hidden = true;
  const error = document.createElement('span');
  error.setAttribute('role', 'status');
  views.before(count, share);
  views.after(disclosure);
  tools.after(chips, error, groups);

  const client = createManifestClient();
  let filters = emptyFilters();
  let revision = 0;
  let writing = false;
  const ready = savedFilters().then(saved => { filters = readFilters(saved); });

  function focusControl(key?: Facet, value?: string) {
    if (!groups.hidden && key) {
      const input = Array.from(groups.querySelectorAll('input')).find(node =>
        node.name === key && (key === 'language' || facetKey(key, node.value) === facetKey(key, value!)));
      if (input) {
        input.focus({ preventScroll: true });
        return;
      }
    }
    disclosure.focus({ preventScroll: true });
  }

  async function change(next: Filters, key?: Facet, value?: string) {
    if (writing) return;
    writing = true;
    groups.inert = chips.inert = true;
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
      groups.inert = chips.inert = false;
      if (!signal.aborted) focusControl(key, value);
    }
  }

  function toggle(key: Facet, value: string) {
    const identity = facetKey(key, value);
    const remaining = filters[key].filter(item => facetKey(key, item) !== identity);
    void change({ ...filters, [key]: remaining.length === filters[key].length
      ? [...remaining, value] : remaining }, key, value);
  }

  function languageControl(values: string[]) {
    const form = document.createElement('form');
    const label = document.createElement('label');
    const input = document.createElement('input');
    const list = document.createElement('datalist');
    const add = button('Add language');
    label.htmlFor = input.id = 'pick-language';
    label.textContent = legends.language;
    list.id = 'pick-language-options';
    input.setAttribute('list', list.id);
    input.type = 'text';
    input.name = 'language';
    input.autocomplete = 'off';
    input.required = true;
    const selected = new Set(filters.language.map(languageName));
    const choices = new Map<string, string>();
    for (const code of values) {
      const name = languageName(code);
      if (selected.has(name)) continue;
      choices.set(name.toLowerCase(), code);
      const option = document.createElement('option');
      option.value = name;
      list.append(option);
    }
    add.type = 'submit';
    input.oninput = () => input.setCustomValidity('');
    form.onsubmit = event => {
      event.preventDefault();
      const code = choices.get(input.value.trim().toLowerCase());
      if (code) {
        input.value = '';
        toggle('language', code);
      } else {
        input.setCustomValidity('Choose an available edition language.');
        input.reportValidity();
      }
    };
    form.append(label, input, list, add);
    return form;
  }

  function renderGroups(options: Filters) {
    const focused = groups.contains(document.activeElement) ? document.activeElement : null;
    const draft = groups.querySelector<HTMLInputElement>('input[name=language]')?.value ?? '';
    groups.replaceChildren(languageControl(options.language));
    groups.querySelector<HTMLInputElement>('input[name=language]')!.value = draft;
    for (const key of ['year', 'genre'] as const) {
      const fieldset = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = legends[key];
      fieldset.append(legend);
      const selected = new Set(filters[key].map(value => facetKey(key, value)));
      const choices = readFilters({ [key]: [...options[key], ...filters[key]] })[key];
      for (const value of choices) {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.name = key;
        input.value = value;
        input.checked = selected.has(facetKey(key, value));
        input.onchange = () => toggle(key, value);
        const wrapper = document.createElement('label');
        wrapper.append(input, value);
        fieldset.append(wrapper);
      }
      groups.append(fieldset);
    }
    if (focused instanceof HTMLInputElement) focusControl(focused.name as Facet, focused.value);
    if (focused instanceof HTMLButtonElement) groups.querySelector('button')?.focus({ preventScroll: true });
  }

  async function render() {
    const ticket = ++revision;
    const current = () => ticket === revision && !signal.aborted;
    await ready;
    if (!current()) return;
    const result = latest;
    share.hidden = !result || !books().some(book => validWork(book.work));
    const applied = hasFilters(filters);
    clear.hidden = !applied;
    count.toggleAttribute('data-filtered', applied);
    chips.replaceChildren();
    for (const key of facets) for (const value of filters[key]) {
      const name = key === 'language' ? languageName(value) : value;
      const chip = button(`${name} ×`);
      chip.setAttribute('aria-label', `Remove ${legends[key]} filter ${name}`);
      chip.onclick = () => toggle(key, value);
      chips.append(chip);
    }
    if (applied) chips.append(clear);
    if (!result) { count.textContent = ''; return; }
    try {
      const manifest = await client.loadManifest();
      if (!current()) return;
      if (result.built && manifest.built !== result.built) throw Error('Catalogue changed');
      const n = manifest.catalogue.n;
      const excluded = new Set(profile.books.map(book => book.id).filter(id => id >= 0 && id < n));
      let matches = n - excluded.size;
      if (!groups.hidden || applied) {
        const rows = await catalogueFacets(manifest);
        if (!current()) return;
        const mask = candidateMask(n, rows, filters);
        if (mask) matches = rows.reduce((sum, row) => sum + Number(mask[row.id] && !excluded.has(row.id)), 0);
        if (!groups.hidden) renderGroups(facetOptions(rows, excluded));
      }
      count.textContent = matches === 0 && applied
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

  disclosure.onclick = () => {
    groups.hidden = !groups.hidden;
    disclosure.setAttribute('aria-expanded', String(!groups.hidden));
    void render();
  };
  clear.onclick = () => void change(emptyFilters());
  share.onclick = async () => {
    share.disabled = true;
    try {
      const { chooseList } = await import('./share-picks.ts');
      if (!signal.aborted) chooseList(books(), share, signal);
    } catch { error.textContent = 'The shortlist could not open. Try again.'; }
    finally { share.disabled = false; }
  };

  signal.addEventListener('abort', () => {
    for (const node of [groups, disclosure, count, chips, share, error]) node.remove();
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
    groups.hidden = clear.hidden = share.hidden = true;
    disclosure.setAttribute('aria-expanded', 'false');
    error.textContent = '';
  }, { signal });
  return render;
}
