import { distinctWorks, pickLine, repeats, subjectLabel } from '../lib/book-display.ts';
import { coverColour, coverUrl, typographicCover } from '../lib/cover.ts';
import { loadManifest } from '../lib/manifest.ts';
import { loadProfile } from '../lib/profile.ts';
import type { CatalogueRow, Profile, Settings, Shelf } from '../lib/types.ts';
import { bookLink, lookup } from './catalogue.ts';
import { getSettings, setBookShelf } from './store.ts';

type Kind = 'cf' | 'text';

/** Books on each neighbour shelf. */
const shelfSize = 6;
/** Neighbours to read, so that the shelf stays full after other editions of one work are removed. */
const candidates = 18;
const generic = /^(fiction|literature|books|general|non[- ]?fiction)$/i;
const genre = /\b(fiction|romance|fantasy|mystery|thriller|poetry|drama|biography|autobiography|memoir|horror|satire|comedy|folklore|essays|short stories|nonfiction)\b/i;

function byline(row: CatalogueRow): string {
  return [row.authors, row.year].filter(value => value != null && value !== '').join(' · ');
}

function chips(subjects: string[]): HTMLElement[] {
  return subjects.map(subject => {
    const chip = document.createElement('span');
    chip.textContent = subjectLabel(subject);
    chip.dir = 'auto';
    return chip;
  });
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
  /** The catalogue description; undefined while it loads. */
  private about?: { text: string; failed: boolean };
  /** The Wikipedia summary; undefined when there is none. */
  private summary?: string;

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
      if (this.row && (next.noExternal !== old?.noExternal || next.version !== old?.version)) {
        void this.showRelated(this.row);
      }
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
    this.dataset.state = 'lookup';
    for (const field of ['actions', 'jacket', 'description', 'search-link', 'subject-group', 'facts', 'wiki', 'why']) {
      this.field(field).hidden = true;
    }
    this.about = this.summary = undefined;
    this.placeAbout();
    this.field('description').parentElement!.toggleAttribute('data-pending', true);
    for (const kind of ['cf', 'text']) {
      const list = this.field(kind).querySelector('ul')!;
      list.replaceChildren();
      list.toggleAttribute('data-pending', true);
    }
    this.field('title').textContent = 'Book details';
    this.field('byline').textContent = '';
    const empty = (message: string) => {
      this.dataset.state = 'empty';
      status.textContent = message;
      this.field('search-link').hidden = false;
    };
    if (work === null && rawId === null) {
      empty('Choose a title from a shelf or search for a book.');
      return;
    }
    if (this.dataset.available === 'false' ||
        (work !== null ? !/^OL\d+W$/.test(work) :
          !/^\d+$/.test(rawId ?? '') || !Number.isSafeInteger(Number(rawId)))) {
      empty('This book could not be found in the catalogue.');
      return;
    }

    status.textContent = 'Looking up this book.';
    try {
      const { built } = await loadManifest();
      const id = Number(rawId);
      const row = work !== null ? await lookup({ kind: 'work', work }, built) :
        (await lookup({ kind: 'rows', ids: [id] }, built)).get(id);
      if (signal.aborted) return;
      if (!row) { empty('This book could not be found in the catalogue.'); return; }
      this.built = built;
      this.field('title').textContent = row.title;
      document.title = `${row.title} | Pustak`;
      // The year is in the facts block, so the byline names only the authors.
      this.field('byline').textContent = row.authors ?? '';
      const why = this.field('why');
      why.textContent = pickLine(params.get('why') ?? '');
      why.title = why.textContent;
      why.hidden = !why.textContent;
      const genres = row.subjects.filter(term => genre.test(term));
      const tag = genres.find(term => !generic.test(term.trim())) ?? genres[0];
      this.field('genre').textContent = tag ? subjectLabel(tag) : '';
      this.field('genre').hidden = this.field('subject-group').hidden = !tag;
      this.showFacts(row, tag);
      this.showCover(row, true, signal);
      this.field('actions').hidden = this.field('jacket').hidden = false;
      this.dataset.state = 'ready';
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
        if (this.dataset.state === 'ready') {
          status.textContent = 'Book details could not load. Reload to try again.';
          this.field('search-link').hidden = false;
          this.querySelectorAll('[data-pending]').forEach(node => node.removeAttribute('data-pending'));
        } else empty('Book details could not load. Reload to try again.');
      }
    }
  }

  private bindShelves(row: CatalogueRow, signal: AbortSignal) {
    const buttons = this.querySelectorAll<HTMLButtonElement>('button[data-shelf]');
    let saved: Shelf | undefined;
    let pending: Shelf | undefined;
    let revision = 0;
    const render = () => {
      for (const button of buttons) {
        const active = button.dataset.shelf === (pending ?? saved);
        const want = button.dataset.shelf === 'to_read';
        button.setAttribute('aria-pressed', String(active));
        button.disabled = pending !== undefined;
        button.textContent = active ? (want ? '✓ Saved to Want to read' : '✓ Marked as read') :
          (want ? 'Want to read' : 'Mark as read');
      }
    };
    const applyProfile = (profile: Profile) => {
      saved = profile.books.find(book => book.id === row.id)?.shelf;
      render();
    };
    render();
    document.addEventListener('pustak:profile-changed', event => {
      ++revision;
      applyProfile((event as CustomEvent<Profile>).detail);
    }, { signal });
    void loadProfile().then(profile => {
      if (!signal.aborted && revision === 0) applyProfile(profile);
    }).catch(() => {});
    for (const button of buttons) {
      button.addEventListener('click', async () => {
        if (pending !== undefined) return;
        ++revision;
        const shelf = button.dataset.shelf as Shelf;
        pending = shelf;
        render();
        try {
          await setBookShelf(row.id, shelf);
          if (signal.aborted) return;
          saved = shelf;
          this.field('status').textContent = shelf === 'read' ? 'Marked as read.' : 'Saved to Want to read.';
        } catch {
          if (!signal.aborted) this.field('status').textContent = 'Your shelf could not be saved. Try again.';
        } finally {
          pending = undefined;
          if (!signal.aborted) render();
        }
      }, { signal });
    }
  }

  /** First published year and up to three subjects; all subjects behind a disclosure. */
  private showFacts(row: CatalogueRow, tag: string | undefined) {
    const year = this.field('fact-year');
    year.querySelector('dd')!.textContent = row.year == null ? '' : String(row.year);
    year.hidden = row.year == null;
    // The genre label is already under the title, so the facts show other subjects.
    const shown = tag?.trim().toLowerCase();
    const picked = row.subjects.filter(term => term.trim() && term.trim().toLowerCase() !== shown).slice(0, 3);
    const subjects = this.field('fact-subjects');
    subjects.querySelector('dd')!.replaceChildren(...chips(picked));
    subjects.hidden = !picked.length;
    const more = this.field<HTMLDetailsElement>('subject-more');
    this.field('subjects').replaceChildren(...chips(row.subjects));
    more.open = false;
    more.hidden = row.subjects.length <= picked.length + (tag ? 1 : 0);
    this.field('facts').hidden = year.hidden && subjects.hidden && more.hidden;
  }

  /**
   * Show one summary block when the Wikipedia summary repeats the catalogue description,
   * or when there is no description. That block is the Wikipedia section with its licence line,
   * moved into the description slot. Otherwise show both.
   */
  private placeAbout() {
    const section = this.field('description');
    const wiki = this.field('wiki');
    const slot = section.parentElement!;
    const notes = this.querySelector('.work-notes')!;
    const { about, summary } = this;
    const lead = summary !== undefined && about !== undefined && (!about.text || repeats(about.text, summary));
    const home = lead ? slot : notes;
    if (wiki.parentElement !== home) home.append(wiki);
    wiki.hidden = summary === undefined;
    section.hidden = lead || about === undefined || (!about.text && !about.failed);
  }

  private async description(id: number, signal: AbortSignal) {
    const section = this.field('description');
    const preview = section.querySelector('p')!;
    const disclosure = section.querySelector('details')!;
    let text = '';
    let failed = false;
    try {
      text = (await lookup({ kind: 'description', id }, this.built))?.trim() ?? '';
      if (signal.aborted) return;
      if (text) {
        preview.textContent = text.replace(/\s+/g, ' ');
        disclosure.querySelector('p')!.textContent = text;
        disclosure.open = false;
        disclosure.hidden = false;
      }
    } catch {
      if (signal.aborted) return;
      failed = true;
      preview.textContent = 'The description could not load.';
      disclosure.hidden = true;
      disclosure.open = false;
    }
    this.about = { text, failed };
    section.parentElement!.removeAttribute('data-pending');
    this.placeAbout();
    if (!text) return;
    const measure = () => {
      if (!disclosure.open && !section.hidden) disclosure.hidden = preview.scrollHeight <= preview.clientHeight + 1;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(preview);
    disclosure.addEventListener('toggle', measure, { signal });
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  }

  private showCover(row: CatalogueRow, local: boolean, signal: AbortSignal) {
    const box = this.field('cover');
    box.style.backgroundColor = coverColour(row.title);
    const image = box.querySelector('img')!;
    image.src = typographicCover(row.title, row.authors);
    if (local || !row.coverId || row.coverId <= 0) return;
    const rendition = new Image();
    rendition.referrerPolicy = 'no-referrer';
    rendition.addEventListener('load', () => {
      if (!signal.aborted && rendition.naturalWidth > 1) image.src = rendition.src;
    }, { once: true, signal });
    rendition.src = coverUrl(row.coverId, 'L');
  }

  private showExternal(row: CatalogueRow, settings: Settings) {
    this.external?.abort();
    this.external = new AbortController();
    const { signal } = this.external;
    this.showCover(row, settings.noExternal, signal);
    const section = this.field('wiki');
    this.summary = undefined;
    section.querySelector('p')!.replaceChildren();
    this.placeAbout();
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
      licence.textContent = 'CC BY-SA 4.0';
      section.querySelector('p')!.replaceChildren(summary.extract, ' ', article, ' (', licence, ').');
      this.summary = summary.extract;
      this.placeAbout();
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
    list.toggleAttribute('data-pending', true);
    status.textContent = 'Looking for related books.';
    try {
      const found = await lookup({
        kind: 'related', shelf: kind, id: row.id, limit: candidates, version: this.settings?.version ?? null,
      }, this.built);
      if (signal.aborted) return;
      // One book per work: editions and adaptations of this book or of a shown book are skipped.
      const books = distinctWorks(row, found, shelfSize);
      const allowArt = this.settings?.noExternal === false;
      let remaining = books.filter(book => allowArt && book.coverId && book.coverId > 0).length;
      let loaded = 0;
      list.className = remaining ? 'cover-grid related-covers' : 'related-list';
      for (const other of books) {
        const item = document.createElement('li');
        const link = bookLink(other);
        const caption = document.createElement('span');
        caption.className = 'cover-caption';
        caption.append(...Array.from(link.childNodes));
        link.append(caption);
        if (remaining) {
          const cover = new Image(144, 216);
          cover.alt = '';
          cover.referrerPolicy = 'no-referrer';
          const fallback = typographicCover(other.title, other.authors);
          link.prepend(cover);
          if (other.coverId && other.coverId > 0) {
            const settle = () => {
              cover.removeEventListener('load', settle);
              cover.removeEventListener('error', settle);
              if (signal.aborted) return;
              if (cover.naturalWidth > 1) ++loaded;
              else cover.src = fallback;
              if (--remaining === 0 && !loaded) {
                list.className = 'related-list';
                list.querySelectorAll('img').forEach(image => image.remove());
              }
            };
            cover.addEventListener('load', settle, { signal });
            cover.addEventListener('error', settle, { signal });
            cover.src = coverUrl(other.coverId, 'M');
          } else cover.src = fallback;
        }
        const credit = document.createElement('span');
        credit.className = 'related-credit';
        credit.dir = 'auto';
        credit.textContent = byline(other);
        item.append(link, credit);
        const shared = sharedSubject(row.subjects, other.subjects);
        const reason = kind === 'cf' ? 'Often read together' : shared ? `Shared subject: ${subjectLabel(shared)}` : '';
        if (reason) {
          const explanation = document.createElement('span');
          explanation.className = 'related-reason';
          explanation.textContent = reason;
          item.append(explanation);
        }
        list.append(item);
      }
      status.textContent = books.length ? '' : 'No related books found.';
    } catch {
      if (!signal.aborted) status.textContent = 'Related books could not load. Reload to try again.';
    } finally {
      if (!signal.aborted) list.removeAttribute('data-pending');
    }
  }
}

if (!customElements.get('pustak-book')) customElements.define('pustak-book', PustakBook);
