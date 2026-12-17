import type { CatalogueRow, Pick } from '../lib/types.ts';
import { ManifestChanged } from '../lib/manifest.ts';
import { lookup } from './catalogue.ts';
import { activate, latest, profile, ready, refreshPicks, settings, vote, type Result } from './store.ts';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

class Picks extends HTMLElement {
  private listeners = new AbortController();
  private renderNumber = 0;
  private pass = 0;
  private external = false;
  private voting = false;
  private retriedRelease = false;
  private grid = element('div');
  private notice = element('p');
  private status = element('p');
  private retry = element('button', 'Try picks again');

  connectedCallback() {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    this.grid.className = 'picks-grid';
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');
    this.retry.hidden = true;
    this.replaceChildren(this.status, this.notice, this.retry, this.grid);
    this.retry.onclick = () => {
      this.retry.hidden = true;
      this.retriedRelease = false;
      void activate();
    };
    document.addEventListener('pustak:score-request', () => { this.renderNumber++; }, { signal });
    document.addEventListener('pustak:picks', e => void this.render((e as CustomEvent<Result>).detail), { signal });
    document.addEventListener('pustak:settings-changed', () => {
      if (latest && this.external !== settings.noExternal) void this.render(latest);
    }, { signal });
    document.addEventListener('pustak:score-progress', e => {
      const { what, bytes, total } = (e as CustomEvent).detail;
      if (!this.pass) this.status.textContent = `${what}${total ? ` (${Math.round(bytes / total * 100)}%)` : ''}`;
    }, { signal });
    document.addEventListener('pustak:score-error', e => this.error((e as CustomEvent).detail), { signal });
    document.addEventListener('pustak:reset-picks', () => {
      this.renderNumber++;
      this.pass = 0;
      this.voting = false;
      this.grid.replaceChildren();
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
    this.renderNumber++;
  }

  private error(message: string) {
    this.status.textContent = message;
    this.retry.hidden = false;
  }

  private previewVote(card: HTMLElement, row: CatalogueRow, reward: 0 | 1,
                      rows: Map<number, CatalogueRow>, picks: Map<number, Pick>) {
    const index = Array.from(this.grid.children).indexOf(card);
    const focused = card.contains(document.activeElement);
    const subjects = new Set(row.subjects);
    const reasons = new Set(picks.get(row.id)?.reasons.map(reason => reason.book));
    card.remove();
    const ranked = [...this.grid.querySelectorAll('article')].map(node => {
      const id = Number(node.dataset.id);
      const other = rows.get(id);
      let overlap = other?.authors && other.authors === row.authors ? 2 : 0;
      overlap += other?.subjects.filter(subject => subjects.has(subject)).length ?? 0;
      overlap += picks.get(id)?.reasons.filter(reason => reasons.has(reason.book)).length ?? 0;
      return { node, overlap };
    });
    // Use the visible books' metadata until the scorer has incorporated the vote.
    ranked.sort((a, b) => reward ? b.overlap - a.overlap : a.overlap - b.overlap);
    this.grid.replaceChildren(...ranked.map(entry => entry.node));
    if (focused) {
      const next = ranked[Math.min(index, ranked.length - 1)]?.node;
      (next?.querySelector<HTMLElement>(`[data-action="${reward ? 'up' : 'down'}"]`) ?? this.status)
        .focus({ preventScroll: true });
    }
    this.status.textContent = 'Updating picks for your vote.';
  }

  private async render(result: Result) {
    const ticket = ++this.renderNumber;
    const current = () => ticket === this.renderNumber && latest?.req === result.req;
    try {
      const ids = new Set<number>();
      const picks = new Map(result.picks.map(pick => [pick.id, pick]));
      for (const pick of result.picks) {
        ids.add(pick.id);
        for (const reason of pick.reasons) ids.add(reason.book);
      }
      const [rows, covers] = await Promise.all([
        lookup({ kind: 'rows', ids: [...ids] }, result.built), import('../lib/cover.ts'),
      ]);
      if (!current()) return;
      const own = new Set(profile.books.map(book => book.id));
      const active = document.activeElement?.closest<HTMLElement>('[data-action]');
      const activeId = active?.closest<HTMLElement>('article')?.dataset.id;
      const expanded = new Set([...this.grid.querySelectorAll('details[open]')].map(
        node => node.closest('article')?.dataset.id,
      ));
      const positions = new Map<string, DOMRect>();
      if (this.voting && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        for (const card of this.grid.querySelectorAll('article')) {
          positions.set(card.dataset.id!, card.getBoundingClientRect());
        }
      }
      this.external = settings.noExternal;
      const fragment = document.createDocumentFragment();
      for (const pick of result.picks) {
        const row = rows.get(pick.id);
        if (!row || own.has(row.id)) continue;
        const title = row.title?.trim() || 'Untitled book';
        const author = row.authors?.trim() || 'Author unknown';
        const card = element('article');
        card.dataset.id = String(row.id);
        const image = element('img');
        image.alt = '';
        image.width = 144;
        image.height = 216;
        image.loading = 'lazy';
        image.referrerPolicy = 'no-referrer';
        image.dataset.cover = String(row.coverId ?? '');
        image.dataset.title = title;
        image.dataset.author = author;
        image.dataset.coverFallback = covers.typographicCover(title, author);
        image.src = image.dataset.coverFallback;
        const link = element('a', title);
        link.href = `/book/?w=${encodeURIComponent(row.work)}`;
        link.dataset.action = 'book';
        link.dir = 'auto';
        const heading = element('h3');
        link.prepend(image);
        heading.append(link);
        const byline = element('p', row.year == null ? author : `${author} · ${row.year}`);
        byline.className = 'pick-meta';
        byline.dir = 'auto';
        const why = this.reasons(row, pick, own, rows);
        why.open = expanded.has(card.dataset.id);
        const actions = element('div');
        actions.className = 'votes';
        for (const reward of [1, 0] as const) {
          const label = reward ? 'Thumbs up' : 'Thumbs down';
          const button = element('button');
          const text = element('span', label);
          text.className = 'sr-only';
          button.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#icon-${reward ? 'up' : 'down'}"/></svg>`;
          button.append(text);
          button.title = label;
          button.setAttribute('aria-label', `${label} for ${title}`);
          button.dataset.action = reward ? 'up' : 'down';
          button.onclick = () => {
            this.voting = true;
            this.previewVote(card, row, reward, rows, picks);
            void vote(row.id, reward).catch(() => this.error('Your vote could not be saved.'));
          };
          actions.append(button);
        }
        card.append(heading, byline, why, actions);
        fragment.append(card);
      }
      this.grid.replaceChildren(fragment);
      if (activeId && active && this.contains(this.grid)) {
        this.grid.querySelector<HTMLElement>(`[data-id="${Number(activeId)}"] [data-action="${active.dataset.action}"]`)?.focus({ preventScroll: true });
      }
      for (const card of this.grid.querySelectorAll('article')) {
        const before = positions.get(card.dataset.id!);
        if (!before) continue;
        const after = card.getBoundingClientRect();
        if (before.x !== after.x || before.y !== after.y) card.animate([
          { transform: `translate(${before.x - after.x}px, ${before.y - after.y}px)` },
          { transform: 'none' },
        ], { duration: 120 });
      }
      this.voting = false;
      this.notice.textContent = result.thin ? 'A few books to go on. Add more for more personal picks.' : '';
      this.status.textContent = result.pass === 2 && (this.pass === 1 || this.pass === 0)
        ? 'Picks refined with reading data' : `${this.grid.childElementCount} picks updated.`;
      this.status.tabIndex = -1;
      this.pass = result.pass;
      this.dataset.pass = String(result.pass);
      this.retry.hidden = true;
      if (result.pass === 2) this.retriedRelease = false;
    } catch (error) {
      if (!current()) return;
      if (error instanceof ManifestChanged && !this.retriedRelease) {
        this.retriedRelease = true;
        refreshPicks(result.req);
      } else this.error('Book details could not load.');
    }
  }

  private reasons(row: CatalogueRow, pick: Pick, own: Set<number>, rows: Map<number, CatalogueRow>) {
    const details = element('details');
    const summary = element('summary', 'Why this pick');
    summary.dataset.action = 'why';
    details.append(summary);
    const list = element('ul');
    const seen = new Set<number>();
    const shared = new Set<string>();
    for (const reason of pick.reasons) {
      const other = rows.get(reason.book);
      if (!other || !own.has(reason.book) || seen.has(reason.book)) continue;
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
