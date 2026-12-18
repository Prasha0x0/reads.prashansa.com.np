import type { CatalogueRow, Pick, ProfileBook, Reason } from '../lib/types.ts';
import { coverColour } from '../lib/cover.ts';
import { ManifestChanged } from '../lib/manifest.ts';
import { lookup } from './catalogue.ts';
import { activate, exportJSON, latest, profile, ready, refreshPicks, restore, vote, type Result } from './store.ts';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

// One shelf book explains at most this many of the first picks.
const SEED_LIMIT = 2;
const FIRST_PICKS = 6;

function reasonLine(reason: Reason, rows: Map<number, CatalogueRow>, own: Map<number, ProfileBook>) {
  const title = rows.get(reason.book)?.title?.trim() || 'Untitled book';
  const source = own.get(reason.book);
  // A thumb vote stores 5 or 1 as a rating; only a real star rating gets the rated wording.
  if (source && source.source !== 'thumb' && source.rating >= 4) {
    return `Because you rated ${title} ${source.rating} stars`;
  }
  return reason.kind === 'cf' ? `Often read with ${title}` : `Similar to ${title}`;
}

interface Feedback {
  id: number;
  title: string;
  reward: 0 | 1;
  saved: Promise<void>;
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
  private dialog = element('dialog');
  private trigger?: HTMLButtonElement;
  private receipt = element('div');
  private selection = element('span');
  private undo = element('button', 'Undo');
  private history: Feedback[] = [];
  private undoing = false;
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
    this.dialog.className = 'pick-explanation';
    this.dialog.setAttribute('aria-labelledby', 'explanation-title');
    this.dialog.addEventListener('close', () => {
      const target = this.trigger;
      this.trigger = undefined;
      target?.setAttribute('aria-expanded', 'false');
      (target?.isConnected ? target : document.getElementById('home-title'))?.focus({ preventScroll: true });
    }, { signal });
    this.dialog.onclick = event => {
      if (event.target !== this.dialog) return;
      const bounds = this.dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) this.dialog.close();
    };
    window.addEventListener('scroll', () => this.positionDialog(), { signal, passive: true });
    window.addEventListener('resize', () => this.positionDialog(), { signal });
    this.receipt.className = 'vote-receipt';
    this.selection.setAttribute('role', 'status');
    this.receipt.replaceChildren(this.selection, this.undo);
    this.updateReceipt();
    this.undo.onclick = () => void this.undoVote();
    this.replaceChildren(this.status, this.notice, this.retry, this.grid, this.more, this.receipt, this.dialog);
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
        const focused = this.trigger?.closest('article') ?? document.activeElement?.closest('article');
        const index = this.builtCards.findIndex(card => card === focused);
        this.batches = Math.max(this.batches, Math.ceil((index + 1) / (columns * 2)));
        this.showCards();
        this.positionDialog();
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
    document.addEventListener('pustak:clearing', () => {
      this.history = [];
      this.updateReceipt();
    }, { signal });
    document.addEventListener('pustak:reset-picks', () => {
      this.revision++;
      this.batches = 1;
      this.refinedRequest = undefined;
      this.builtCards = [];
      if (this.dialog.open) this.dialog.close();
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
    // A returning reader with a saved library sees picks at once; a first visit stays idle.
    void ready.then(() => { if (profile.books.length && !signal.aborted) interaction(); });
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

  private updateReceipt() {
    const entry = this.history.at(-1);
    this.receipt.hidden = !entry;
    this.selection.textContent = entry ? `${entry.reward ? 'More' : 'Less'} like this selected for ${entry.title}.` : '';
    this.undo.setAttribute('aria-disabled', String(this.undoing));
  }

  private async undoVote() {
    const entry = this.history.at(-1);
    if (!entry || this.undoing) return;
    this.undoing = true;
    this.updateReceipt();
    try {
      await entry.saved;
      if (!this.history.includes(entry)) return;
      const backup = JSON.parse(await exportJSON());
      const books: ProfileBook[] = backup.profile.books;
      const index = books.findIndex(book => book.id === entry.id && book.source === 'thumb'
        && book.rating === (entry.reward ? 5 : 1));
      if (index >= 0) {
        books.splice(index, 1);
        await restore(JSON.stringify(backup), { keepSummary: true });
      }
      this.history = this.history.filter(item => item !== entry);
      this.status.textContent = 'Vote undone.';
      if (!this.history.length) document.getElementById('home-title')?.focus({ preventScroll: true });
    } catch {
      this.selection.textContent = 'The vote could not be undone. Try Undo again.';
      return;
    } finally {
      this.undoing = false;
      this.undo.setAttribute('aria-disabled', 'false');
    }
    this.updateReceipt();
  }

  private positionDialog() {
    if (!this.dialog.open || !this.trigger) return;
    if (matchMedia('(max-width: 41.99rem)').matches) {
      this.dialog.style.removeProperty('left');
      this.dialog.style.removeProperty('top');
      return;
    }
    const anchor = this.trigger.getBoundingClientRect();
    const { width, height } = this.dialog.getBoundingClientRect();
    const below = anchor.bottom + 4;
    const top = below + height <= innerHeight - 8 ? below : anchor.top - height - 4;
    this.dialog.style.left = `${Math.max(8, Math.min(anchor.left, document.documentElement.clientWidth - width - 8))}px`;
    this.dialog.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
  }

  private explanation(title: string, line: string, reasons: Reason[], rows: Map<number, CatalogueRow>,
    own: Map<number, ProfileBook>) {
    const button = element('button', 'Why this pick');
    button.dataset.action = 'why';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.onclick = () => {
      const name = element('h3', title);
      name.id = 'explanation-title';
      const list = element('ul');
      for (const reason of reasons.slice(0, 3)) list.append(element('li', reasonLine(reason, rows, own)));
      const close = element('button', 'Close');
      close.onclick = () => this.dialog.close();
      this.dialog.replaceChildren(name, list.childElementCount ? list : element('p', line), close);
      this.trigger = button;
      button.setAttribute('aria-expanded', 'true');
      if (!this.dialog.open) this.dialog.showModal();
      this.positionDialog();
      close.focus({ preventScroll: true });
    };
    return button;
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
      const active = this.trigger ?? document.activeElement?.closest<HTMLElement>('[data-action]');
      const activeId = active?.closest<HTMLElement>('article')?.dataset.id;
      const cards: HTMLElement[] = [];
      const explained = new Map<number, number>();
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
        image.decoding = 'async';
        image.dataset.cover = String(row.coverId ?? '');
        image.dataset.title = title;
        image.dataset.author = author;
        const frame = element('span');
        frame.className = 'jacket';
        frame.dataset.title = title;
        frame.style.setProperty('--cover-ground', coverColour(title));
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
        // Title and author share one subgrid row, so the author follows the title directly.
        const head = element('div');
        head.className = 'pick-head';
        head.append(heading, byline);
        const reasons = pick.reasons.filter(reason => {
          const source = own.get(reason.book);
          return reason.amount > 0 && rows.has(reason.book) && source && source.shelf !== 'dnf'
            && (source.rating === 0 || source.rating >= 3);
        }).sort((a, b) => b.amount - a.amount);
        // Among the first picks, move to the next strongest reason when its shelf book
        // already explains SEED_LIMIT earlier picks. The chosen reason leads the list.
        if (cards.length < FIRST_PICKS && reasons.length) {
          const fresh = (explained.get(reasons[0].book) ?? 0) < SEED_LIMIT ? 0
            : reasons.findIndex(reason => (explained.get(reason.book) ?? 0) < SEED_LIMIT);
          if (fresh > 0) reasons.unshift(...reasons.splice(fresh, 1));
          explained.set(reasons[0].book, (explained.get(reasons[0].book) ?? 0) + 1);
        }
        const explanation = reasons.length ? reasonLine(reasons[0], rows, own) : pick.reasons.length
          ? 'Selected from your reading profile' : 'Popular with readers';
        // The book page repeats why this pick appeared (text only, shown with textContent).
        link.href += `&why=${encodeURIComponent(explanation.slice(0, 80))}`;
        const line = element('p', explanation);
        line.className = 'pick-reason';
        line.dir = 'auto';
        const why = this.explanation(title, explanation, reasons, rows, own);
        const actions = element('div');
        actions.className = 'votes';
        actions.setAttribute('role', 'group');
        actions.setAttribute('aria-label', `Feedback for ${title}`);
        for (const reward of [1, 0] as const) {
          const label = reward ? 'More like this' : 'Less like this';
          const button = element('button');
          button.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#icon-${reward ? 'up' : 'down'}"/></svg>`;
          button.title = label;
          button.setAttribute('aria-label', label);
          button.setAttribute('aria-pressed', 'false');
          button.dataset.action = reward ? 'up' : 'down';
          button.onclick = () => {
            if (this.undoing || this.history.some(item => item.id === row.id)) return;
            button.setAttribute('aria-pressed', 'true');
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
            const entry = { id: row.id, title, reward, saved: Promise.resolve(vote(row.id, reward)).then(() => {}) };
            this.history.push(entry);
            this.updateReceipt();
            this.undo.focus({ preventScroll: true });
            void entry.saved.catch(() => {
              this.history = this.history.filter(item => item !== entry);
              this.updateReceipt();
              if (latest) void this.render(latest);
              this.error('Your vote could not be saved.');
            });
          };
          actions.append(button);
        }
        const foot = element('div');
        foot.className = 'pick-foot';
        foot.append(why, actions);
        card.append(head, line, foot);
        cards.push(card);
      }
      this.columns = this.readColumns();
      this.builtCards = cards;
      if (activeId && this.dialog.open) {
        const index = cards.findIndex(card => card.dataset.id === activeId);
        this.batches = Math.max(this.batches, Math.ceil((index + 1) / (2 * this.columns)));
      }
      this.showCards();
      if (activeId && active) {
        const replacement = this.grid.querySelector<HTMLElement>(
          `[data-id="${Number(activeId)}"] [data-action="${active.dataset.action}"]`);
        if (this.dialog.open && replacement) replacement.click();
        else if (this.dialog.open) this.dialog.close();
        else replacement?.focus({ preventScroll: true });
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
}

customElements.define('pustak-picks', Picks);
