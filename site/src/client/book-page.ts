import { coverColour, coverUrl, typographicCover } from '../lib/cover.ts';
import { loadManifest } from '../lib/manifest.ts';
import type { CatalogueRow, Settings, Shelf } from '../lib/types.ts';
import { bookLink, lookup } from './catalogue.ts';
import { score, getSettings, setBookShelf } from './store.ts';

type Kind = 'cf' | 'text';

const generic = /^(fiction|literature|books|general|non[- ]?fiction)$/i;
const genre = /\b(fiction|romance|fantasy|mystery|thriller|poetry|drama|biography|autobiography|memoir|horror|satire|comedy|folklore|essays|short stories|nonfiction)\b/i;

function byline(row: CatalogueRow): string {
  return [row.authors, row.year].filter(value => value != null && value !== '').join(' · ');
}

function sharedSubject(subjects: string[], others: string[]): string | undefined {
  const keys = new Set(others.map(term => term.trim().toLowerCase()));
  const matches = subjects.filter(term => keys.has(term.trim().toLowerCase()));
  return matches.find(term => !generic.test(term.trim())) ?? matches[0];
}

class PustakBook extends HTMLElement {
  private lifetime?: AbortController;
  private external?: AbortController;
  private related?: AbortController;
  private row?: CatalogueRow;
  private built = '';
  private settings?: Settings;

  private field<T extends HTMLElement = HTMLElement>(name: string): T {
    return this.querySelector<T>(`[data-${name}]`)!;
  }

  connectedCallback() {
    this.disconnectedCallback();
    const life = this.lifetime = new AbortController();
    this.row = undefined;
    this.settings = undefined;
    document.addEventListener('pustak:settings-changed', event => {
      const next = (event as CustomEvent<Settings>).detail;
      const old = this.settings;
      this.settings = next;
      if (this.row && next.noExternal !== old?.noExternal) this.showExternal(this.row, next);
    }, { signal: life.signal });
    document.addEventListener('pustak:reset-picks', () => {
      if (this.row) void this.showRelated(this.row);
    }, { signal: life.signal });
    void this.open(life.signal);
  }

  disconnectedCallback() {
    this.lifetime?.abort();
    this.external?.abort();
    this.related?.abort();
  }

  private async open(signal: AbortSignal) {
    const params = new URLSearchParams(location.search);
    const work = params.get('w');
    const rawId = params.get('id');
    const status = this.field('status');
    this.field('details').hidden = this.field('actions').hidden = this.field('jacket').hidden = true;
    this.field('search-link').hidden = true;
    this.field('title').textContent = 'Book details';
    this.field('byline').textContent = '';
    this.field('genre').hidden = true;
    const missing = () => {
      status.textContent = 'This book could not be found in the catalogue.';
      this.field('search-link').hidden = false;
    };
    if (work === null && rawId === null) {
      this.field('search-link').hidden = false;
      return;
    }
    if (this.dataset.available === 'false' ||
        (work !== null ? !/^OL\d+W$/.test(work) :
          !/^\d+$/.test(rawId ?? '') || !Number.isSafeInteger(Number(rawId)))) {
      missing();
      return;
    }

    status.textContent = 'Looking up this book.';
    try {
      const { built } = await loadManifest();
      const id = Number(rawId);
      const row = work !== null ? await lookup({ kind: 'work', work }, built) :
        (await lookup({ kind: 'rows', ids: [id] }, built)).get(id);
      if (signal.aborted) return;
      if (!row) { missing(); return; }
      this.built = built;
      this.field('title').textContent = row.title;
      document.title = `${row.title} | Pustak`;
      this.field('byline').textContent = byline(row);
      const genres = row.subjects.filter(term => genre.test(term));
      const tag = genres.find(term => !generic.test(term.trim())) ?? genres[0];
      this.field('genre').textContent = tag ?? '';
      this.field('genre').hidden = !tag;
      this.field('subjects').replaceChildren(...row.subjects.map(subject => {
        const chip = document.createElement('span');
        chip.textContent = subject;
        chip.dir = 'auto';
        return chip;
      }));
      this.showCover(row, true, signal);
      this.field('details').hidden = this.field('actions').hidden = this.field('jacket').hidden = false;
      status.textContent = '';
      this.bindShelves(row, signal);
      void this.description(row.id, signal);
      const saved = await getSettings();
      if (signal.aborted) return;
      this.settings ??= saved;
      this.row = row;
      this.showExternal(row, this.settings);
      void this.showRelated(row);
    } catch (error) {
      console.error(error);
      if (!signal.aborted) {
        status.textContent = 'Book details could not load. Reload to try again.';
        this.field('search-link').hidden = false;
      }
    }
  }

  private bindShelves(row: CatalogueRow, signal: AbortSignal) {
    for (const button of this.querySelectorAll<HTMLButtonElement>('button[data-shelf]')) {
      button.addEventListener('click', async () => {
        try {
          const shelf = button.dataset.shelf as Shelf;
          await setBookShelf(row.id, shelf);
          if (!signal.aborted) this.field('status').textContent = shelf === 'read' ?
            'Saved to books you have read.' : 'Saved to books you want to read.';
        } catch {
          if (!signal.aborted) this.field('status').textContent = 'Your shelf could not be saved. Try again.';
        }
      }, { signal });
    }
  }

  private async description(id: number, signal: AbortSignal) {
    const section = this.field('description');
    section.hidden = true;
    try {
      const text = await lookup({ kind: 'description', id }, this.built);
      if (signal.aborted || !text) return;
      const preview = section.querySelector('p')!;
      const disclosure = section.querySelector('details')!;
      const split = text.length > 320 ? text.lastIndexOf(' ', 320) : -1;
      preview.textContent = split > 0 ? text.slice(0, split) + '…' : text;
      disclosure.hidden = split <= 0;
      disclosure.open = false;
      disclosure.querySelector('p')!.textContent = text;
      section.hidden = false;
    } catch {
      if (!signal.aborted) {
        section.querySelector('p')!.textContent = 'The description could not load.';
        section.querySelector('details')!.hidden = true;
        section.hidden = false;
      }
    }
  }

  private showCover(row: CatalogueRow, local: boolean, signal: AbortSignal) {
    const box = this.field('cover');
    box.style.backgroundColor = coverColour(row.title);
    const image = box.querySelector('img')!;
    const fallback = typographicCover(row.title, row.authors);
    image.src = fallback;
    if (local || !row.coverId || row.coverId <= 0) return;
    const rendition = new Image();
    rendition.referrerPolicy = 'no-referrer';
    rendition.addEventListener('load', () => {
      if (!signal.aborted && rendition.naturalWidth > 1) image.src = rendition.src;
    }, { once: true, signal });
    rendition.src = coverUrl(row.coverId, 'M').replace(/-M(?=\.)/, '-L');
  }

  private showExternal(row: CatalogueRow, settings: Settings) {
    this.external?.abort();
    this.external = new AbortController();
    const { signal } = this.external;
    this.showCover(row, settings.noExternal, signal);
    const section = this.field('wiki');
    section.hidden = true;
    section.querySelector('p')!.replaceChildren();
    if (settings.noExternal || !row.wikipedia) return;
    void this.wikipedia(row.wikipedia, section, signal);
  }

  private async wikipedia(title: string, section: HTMLElement, signal: AbortSignal) {
    const path = encodeURIComponent(title.replaceAll(' ', '_'));
    try {
      const response = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${path}`, {
        signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      });
      if (!response.ok) return;
      const summary = await response.json();
      if (signal.aborted || typeof summary.extract !== 'string' || !summary.extract.trim()) return;
      const article = document.createElement('a');
      article.href = `https://en.wikipedia.org/wiki/${path}`;
      article.textContent = 'Wikipedia';
      const licence = document.createElement('a');
      licence.href = 'https://creativecommons.org/licenses/by-sa/4.0/';
      licence.textContent = 'CC BY-BY-SA 4.0'.replace('BY-BY', 'BY');
      section.querySelector('p')!.replaceChildren(summary.extract, ' ', article, ' (', licence, ').');
      section.hidden = false;
    } catch {
      // A summary is optional.
    }
  }

  private async showRelated(row: CatalogueRow) {
    this.related?.abort();
    this.related = new AbortController();
    const { signal } = this.related;
    await Promise.all((['cf', 'text'] as const).map(kind => this.showKind(row, kind, signal)));
  }

  private async showKind(row: CatalogueRow, kind: Kind, signal: AbortSignal) {
    const section = this.field(kind);
    const list = section.querySelector('ul')!;
    const status = section.querySelector('[role="status"]')!;
    list.replaceChildren();
    status.textContent = 'Looking for related books.';
    try {
      const reply = await score({ type: 'similar', id: row.id, kind, k: 6, built: this.built });
      if (signal.aborted) return;
      if (reply.type !== 'similar' || reply.built !== this.built) throw new Error('Catalogue changed.');
      const rows = await lookup({ kind: 'rows', ids: reply.picks.map(p => p.id) }, reply.built);
      if (signal.aborted) return;
      const items = reply.picks.flatMap(pick => {
        const other = rows.get(pick.id);
        if (!other || other.id === row.id) return [];
        const item = document.createElement('li');
        const shared = sharedSubject(row.subjects, other.subjects);
        const reason = kind === 'cf' ? 'Often read together' : shared ? `Shared subject: ${shared}` : '';
        const link = bookLink(other);
        const caption = document.createElement('span');
        caption.className = 'cover-caption';
        caption.append(...Array.from(link.childNodes));
        const cover = document.createElement('img');
        cover.alt = '';
        cover.width = 144;
        cover.height = 216;
        cover.loading = 'lazy';
        cover.src = typographicCover(other.title, other.authors);
        link.append(cover, caption);
        const credit = document.createElement('span');
        credit.className = 'related-credit';
        credit.dir = 'auto';
        credit.textContent = byline(other);
        item.append(link, credit);
        if (reason) {
          const explanation = document.createElement('span');
          explanation.className = 'related-reason';
          explanation.textContent = reason;
          item.append(explanation);
        }
        return [item];
      });
      list.replaceChildren(...items);
      status.textContent = items.length ? '' : 'No related books found.';
    } catch {
      if (!signal.aborted) status.textContent = 'Related books could not load. Reload to try again.';
    }
  }
}

if (!customElements.get('pustak-book')) customElements.define('pustak-book', PustakBook);
