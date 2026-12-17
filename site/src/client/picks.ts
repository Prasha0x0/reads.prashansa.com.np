import type { CatalogueRow, Pick, ProfileBook, Reason } from '../lib/types.ts';
import { ManifestChanged } from '../lib/manifest.ts';
import { lookup } from './catalogue.ts';
import { activate, latest, profile, ready, refreshPicks, vote, type Result } from './store.ts';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function positiveReasons(pick: Pick, own: Map<number, ProfileBook>, rows: Map<number, CatalogueRow>) {
  return pick.reasons.filter(reason => {
    const book = own.get(reason.book);
    return reason.amount > 0 && rows.has(reason.book) && book && book.shelf !== 'dnf'
      && (book.rating === 0 || book.rating >= 3);
  }).sort((a, b) => b.amount - a.amount);
}

function reasonLine(reasons: Reason[], own: Map<number, ProfileBook>, rows: Map<number, CatalogueRow>) {
  const first = reasons[0];
  if (!first) return own.size ? 'Selected from your reading profile' : 'Popular with readers';
  const book = own.get(first.book)!;
  const title = rows.get(first.book)!.title || 'Untitled book';
  if (book.rating >= 4) return `Because you liked ${title}`;
  return `From your shelf: ${title}`;
}

class Picks extends HTMLElement {
  private listeners = new AbortController();
  private revision = 0;
  private retried = false;
  private grid = element('div');
  private notice = element('p');
  private status = element('p');
  private retry = element('button', 'Try picks again');
  private more = element('button', 'Show more picks');
  private batches = 1;
  private builtCards: HTMLElement[] = [];
  private columns = 2;
  private observer?: ResizeObserver;
  private refinedRequest?: Result['req'];

  connectedCallback() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    this.grid.className = 'picks-grid';
    this.status.setAttribute('role', 'status');
    this.status.className = 'sr-only';
    this.status.tabIndex = -1;
    this.retry.hidden = this.more.hidden = true;
    this.replaceChildren(this.status, this.notice, this.retry, this.grid, this.more);
    this.more.onclick = () => {
      const previous = this.grid.childElementCount;
      this.batches++;
      this.showCards();
      this.grid.children[previous]?.querySelector<HTMLElement>('[data-action=book]')?.focus();
    };
    this.observer = new ResizeObserver(() => {
      const columns = this.readColumns();
      if (columns !== this.columns) {
        this.columns = columns;
        const focused = document.activeElement?.closest('article');
        const index = this.builtCards.findIndex(card => card === focused);
        this.batches = Math.max(this.batches, Math.ceil((index + 1) / (columns * 2)));
        this.showCards();
      }
    });
    this.observer.observe(this.grid);
    this.retry.onclick = () => {
      this.retry.hidden = true;
      this.retried = false;
      void activate();
    };
    document.addEventListener('pustak:score-request', () => { this.revision++; }, { signal });
    document.addEventListener('pustak:picks', e => void this.render((e as CustomEvent<Result>).detail), { signal });
    document.addEventListener('pustak:score-progress', e => {
      if (this.builtCards.length) return;
      const { what } = (e as CustomEvent).detail;
      if (this.status.textContent !== what) this.status.textContent = what;
    }, { signal });
    document.addEventListener('pustak:score-error', e => this.error((e as CustomEvent).detail), { signal });
    document.addEventListener('pustak:reset-picks', () => {
      this.revision++;
      this.batches = 1;
      this.refinedRequest = undefined;
      this.builtCards = [];
      this.showCards();
      this.notice.textContent = '';
      this.status.textContent = '';
      this.retry.hidden = true;
      delete this.dataset.pass;
    }, { signal });
    const interaction = () => {
      for (const name of ['pointerdown', 'keydown', 'click', 'change']) {
        window.removeEventListener(name, interaction, true);
      }
      void activate();
    };
    for (const name of ['pointerdown', 'keydown', 'click', 'change']) {
      window.addEventListener(name, interaction, { signal, capture: true });
    }
    void ready.then(() => { if (latest && !signal.aborted) void this.render(latest); });
  }

  disconnectedCallback() {
    this.listeners.abort();
    this.observer?.disconnect();
    this.revision++;
  }

  private readColumns() {
    return Number(getComputedStyle(this.grid).getPropertyValue('--columns')) || 2;
  }

  private showCards() {
    const limit = Math.min(this.builtCards.length, this.batches * this.columns * 2);
    for (let i = 0; i < limit; i++) {
      const card = this.builtCards[i];
      if (this.grid.children[i] !== card) this.grid.insertBefore(card, this.grid.children[i] ?? null);
    }
    while (this.grid.childElementCount > limit) this.grid.lastElementChild!.remove();
    this.more.hidden = limit >= this.builtCards.length;
  }

  private error(message: string) {
    this.status.className = '';
    this.status.textContent = message;
    this.retry.hidden = false;
  }

  private async render(result: Result) {
    const ticket = ++this.revision;
    const current = () => ticket === this.revision && latest?.req === result.req;
    try {
      const ids = new Set<number>();
      for (const pick of result.picks) {
        ids.add(pick.id);
        for (const reason of pick.reasons) ids.add(reason.book);
      }
      const rows = await lookup({ kind: 'rows', ids: [...ids] }, result.built);
      if (!current()) return;
      const own = new Map(profile.books.map(book => [book.id, book]));
      const picks = new Map(result.picks.map(pick => [pick.id, pick]));
      const active = document.activeElement?.closest<HTMLElement>('[data-action]');
      const activeId = active?.closest<HTMLElement>('article')?.dataset.id;
      const expanded = new Set([...this.grid.querySelectorAll('details[open]')].map(
        node => node.closest('article')?.dataset.id,
      ));
      const cards: HTMLElement[] = [];
      for (const pick of result.picks) {
        const row = rows.get(pick.id);
        if (!row || own.has(row.id)) continue;
        const title = row.title?.trim() || 'Untitled book';
        const author = row.authors?.trim() || 'Author unknown';
        const card = element('article');
        card.dataset.id = String(row.id);
        const image = element('img');
        image.alt = '';
        image.width = 160;
        image.height = 240;
        image.loading = 'lazy';
        image.dataset.cover = String(row.coverId ?? '');
        image.dataset.title = title;
        image.dataset.author = author;
        const frame = element('span');
        frame.className = 'jacket';
        frame.dataset.title = title;
        frame.setAttribute('aria-hidden', 'true');
        frame.append(image);
        const caption = element('span', title);
        caption.className = 'pick-title';
        const link = element('a');
        link.href = `/book/?w=${encodeURIComponent(row.work)}`;
        link.dataset.action = 'book';
        link.dir = 'auto';
        link.append(frame, caption);
        const heading = element('h3');
        heading.append(link);
        const byline = element('p', row.year == null ? author : `${author} · ${row.year}`);
        byline.className = 'pick-meta';
        byline.dir = 'auto';
        const reasons = positiveReasons(pick, own, rows);
        const line = element('p', reasonLine(reasons, own, rows));
        line.className = 'pick-reason';
        line.dir = 'auto';
        const why = this.reasons(row, reasons, rows);
        why.open = expanded.has(card.dataset.id);
        const actions = element('div');
        actions.className = 'votes';
        for (const reward of [1, 0] as const) {
          const label = reward ? 'Thumbs up' : 'Thumbs down';
          const button = element('button');
          button.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#icon-${reward ? 'up' : 'down'}"/></svg>`;
          button.title = label;
          button.setAttribute('aria-label', `${label} for ${title}`);
          button.dataset.action = reward ? 'up' : 'down';
          button.onclick = () => {
            const index = this.builtCards.indexOf(card);
            const subjects = new Set(row.subjects);
            const contributors = new Set(pick.reasons.map(reason => reason.book));
            const overlap = (node: HTMLElement) => {
              const id = Number(node.dataset.id);
              const other = rows.get(id);
              return (other?.authors && other.authors === row.authors ? 2 : 0)
                + (other?.subjects.filter(subject => subjects.has(subject)).length ?? 0)
                + (picks.get(id)?.reasons.filter(reason => contributors.has(reason.book)).length ?? 0);
            };
            this.builtCards = this.builtCards.filter(node => node !== card)
              .map(node => ({ node, weight: overlap(node) }))
              .sort((a, b) => reward ? b.weight - a.weight : a.weight - b.weight)
              .map(entry => entry.node);
            this.showCards();
            const next = this.grid.children[Math.min(index, this.grid.childElementCount - 1)];
            (next?.querySelector<HTMLElement>(`[data-action="${button.dataset.action}"]`) ?? this.status)
              .focus({ preventScroll: true });
            this.status.textContent = 'Updating picks for your vote.';
            void vote(row.id, reward).catch(() => {
              if (latest) void this.render(latest);
              this.error('Your vote could not be saved.');
            });
          };
          actions.append(button);
        }
        card.append(heading, byline, line, why, actions);
        cards.push(card);
      }
      this.columns = this.readColumns();
      this.builtCards = cards;
      this.showCards();
      if (activeId && active) {
        this.grid.querySelector<HTMLElement>(`[data-id="${Number(activeId)}"] [data-action="${active.dataset.action}"]`)
          ?.focus({ preventScroll: true });
      }
      this.notice.textContent = result.thin ? 'A few books to go on. Add more for more personal picks.'
        : cards.length ? '' : 'No picks are available for this library.';
      this.status.className = 'sr-only';
      if (result.pass === 2 && (this.refinedRequest !== result.req || this.dataset.pass !== '2')) {
        this.status.textContent = 'Picks refined with reading data';
        this.refinedRequest = result.req;
      } else if (result.pass === 1) this.status.textContent = 'First picks ready.';
      this.dataset.pass = String(result.pass);
      this.retry.hidden = true;
      if (result.pass === 2) this.retried = false;
    } catch (error) {
      if (!current()) return;
      if (error instanceof ManifestChanged && !this.retried) {
        this.retried = true;
        refreshPicks(result.req);
      } else this.error('Book details could not load.');
    }
  }

  private reasons(row: CatalogueRow, reasons: Reason[], rows: Map<number, CatalogueRow>) {
    const details = element('details');
    const summary = element('summary', 'Why this pick');
    summary.dataset.action = 'why';
    details.append(summary);
    const list = element('ul');
    const seen = new Set<number>();
    const shared = new Set<string>();
    for (const reason of reasons) {
      if (seen.has(reason.book)) continue;
      const other = rows.get(reason.book)!;
      seen.add(reason.book);
      const kind = reason.kind === 'cf' ? 'readers like you also read it' : 'similar in content';
      list.append(element('li', `${other.title || 'Untitled book'} (${kind})`));
      for (const subject of other.subjects ?? []) if (row.subjects?.includes(subject)) shared.add(subject);
      if (seen.size === 3) break;
    }
    details.append(list.childElementCount ? list : element('p', 'No individual book reason is available.'));
    if (shared.size) details.append(element('p', `Shared subjects: ${[...shared].join(', ')}`));
    return details;
  }
}

customElements.define('pustak-picks', Picks);
