import type { CatalogueRow, ProfileBook, Reason } from '../lib/types.ts';
import { loadManifest, ManifestChanged } from '../lib/manifest.ts';
import { bookCard } from './book-card.ts';
import { lookup } from './catalogue.ts';
import type { ShareBook } from './share-picks.ts';
import { activate, exportJSON, latest, profile, ready, refreshPicks, restore, summary, vote, type Result } from './store.ts';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

const SEED_LIMIT = 2;
const FIRST_PICKS = 6;

function shelfTitle(reason: Reason, rows: Map<number, CatalogueRow>) {
  return rows.get(reason.book)?.title?.trim() || 'Untitled book';
}

function reasonLine(reason: Reason, rows: Map<number, CatalogueRow>, own: Map<number, ProfileBook>) {
  const title = shelfTitle(reason, rows);
  const source = own.get(reason.book);
  if (source && source.source !== 'thumb' && source.source !== 'pick' &&
      (source.rating === 4 || source.rating === 5)) {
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
  private shareBooks = new WeakMap<HTMLElement, ShareBook>();
  private tools?: Promise<(() => Promise<void>) | undefined>;
  private updateReason = new WeakMap<HTMLElement, (counts?: Map<number, number>) => void>();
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
      window.addEventListener(name, interaction, true);
    }
    void ready.then(() => {
      if ((profile.books.length || summary) && !signal.aborted) interaction();
      if (latest && !signal.aborted) void this.render(latest);
    });
  }

  disconnectedCallback() {
    this.listeners.abort();
    this.tools = undefined;
    this.observer?.disconnect();
    this.revision++;
  }

  private async syncTools() {
    const sliders = this.parentElement?.querySelector<HTMLElement>('#pick-adjustments');
    if (!sliders) return;
    const { signal } = this.listeners;
    try {
      this.tools ??= import('./pick-tools.ts').then(({ mountPickTools }) => {
        if (signal.aborted) return;
        return mountPickTools(sliders, signal, () => this.builtCards.map(card => this.shareBooks.get(card)!));
      });
      const refresh = await this.tools;
      if (!signal.aborted) await refresh?.();
    } catch {
      if (!signal.aborted) {
        this.tools = undefined;
        this.error('Pick controls could not load.');
      }
    }
  }

  private readColumns() {
    return Number(getComputedStyle(this.grid).getPropertyValue('--columns')) || 2;
  }

  private showCards() {
    const limit = Math.min(this.builtCards.length, this.batches * this.columns * 2);
    const counts = new Map<number, number>();
    for (let i = 0; i < limit; i++) {
      const card = this.builtCards[i];
      this.updateReason.get(card)?.(i < FIRST_PICKS ? counts : undefined);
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
    const top = below + height <= innerHeight - 8 ? below : anchor.top - height - 8 + 4;
    this.dialog.style.left = `${Math.max(8, Math.min(anchor.left, document.documentElement.clientWidth - width - 8))}px`;
    this.dialog.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
  }

  private explanation(title: string, reasons: Reason[], rows: Map<number, CatalogueRow>, hasProfileSignal: boolean) {
    const button = element('button', 'Why this pick');
    button.dataset.action = 'why';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.onclick = () => {
      const name = element('h3', title);
      name.id = 'explanation-title';
      const strongest = reasons[0];
      const lead = element('p');
      if (strongest) {
        const seed = shelfTitle(strongest, rows);
        lead.textContent = strongest.kind === 'cf'
          ? `Readers who shelved ${seed} often shelved this book.`
          : `Close in subject and description to ${seed}.`;
      } else {
        lead.textContent = hasProfileSignal
          ? 'Your reading profile contributed to this pick.'
          : 'This book is popular with readers.';
      }
      this.dialog.replaceChildren(name, lead);
      if (strongest) {
        const seed = shelfTitle(strongest, rows);
        const others = new Set<string>();
        for (const reason of reasons.slice(1)) {
          const other = shelfTitle(reason, rows);
          if (reason.book !== strongest.book && other !== seed) others.add(other);
        }
        if (others.size) {
          const titles = new Intl.ListFormat('en').format([...others]);
          this.dialog.append(element('p', `Other matches from your shelf include ${titles}.`));
        }
      }
      const close = element('button', 'Close');
      close.onclick = () => this.dialog.close();
      this.dialog.append(close);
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
      const [rows, manifest] = await Promise.all([
        lookup({ kind: 'rows', ids: [...ids] }, result.built), loadManifest(),
      ]);
      if (!current()) return;
      const own = new Map(profile.books.map(book => [book.id, book]));
      const picks = new Map(result.picks.map(pick => [pick.id, pick]));
      const active = this.trigger ?? this.grid.querySelector<HTMLElement>('[data-action]:focus');
      const activeId = active?.closest<HTMLElement>('article')?.dataset.id;
      const cards: HTMLElement[] = [];
      for (const pick of result.picks) {
        const row = rows.get(pick.id);
        if (!row || own.has(row.id)) continue;
        const { card, link, title } = bookCard(row, manifest.reader);
        this.shareBooks.set(card, { work: row.work, title, author: row.authors?.trim() || 'Author unknown' });
        const reasons = pick.reasons.filter(reason => {
          const source = own.get(reason.book);
          return reason.amount > 0 && rows.has(reason.book) && source && source.shelf !== 'dnf'
            && (source.rating === 0 || source.rating >= 3);
        }).sort((a, b) => b.amount - a.amount);
        const line = element('p');
        line.className = 'pick-reason';
        line.dir = 'auto';
        const why = this.explanation(title, reasons, rows, pick.reasons.length > 0);
        this.updateReason.set(card, counts => {
          const first = counts ? reasons.find(reason => (counts.get(reason.book) ?? 0) < SEED_LIMIT) : reasons[0];
          if (counts && first) counts.set(first.book, (counts.get(first.book) ?? 0) + 1);
          const explanation = first ? reasonLine(first, rows, own) : pick.reasons.length
            ? 'Selected from your reading profile' : 'Popular with readers';
          if (line.textContent === explanation) return;
          line.textContent = explanation;
          link.hash = new URLSearchParams({ why: Array.from(explanation).slice(0, 80).join('') }).toString();
        });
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
        card.append(line, foot);
        cards.push(card);
      }
      this.columns = this.readColumns();
      this.builtCards = cards;
      if (activeId) {
        const index = cards.findIndex(card => card.dataset.id === activeId);
        this.batches = Math.max(this.batches, Math.ceil((index + 1) / (2 * this.columns)));
      }
      this.showCards();
      if (activeId && active) {
        const replacement = this.grid.querySelector<HTMLElement>(
          `[data-id="${Number(activeId)}"] [data-action="${active.dataset.action}"]`);
        if (this.dialog.open && replacement) replacement.click();
        else if (this.dialog.open) this.dialog.close();
        else (replacement ?? document.getElementById('home-title'))?.focus({ preventScroll: true });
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
      void this.syncTools();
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
