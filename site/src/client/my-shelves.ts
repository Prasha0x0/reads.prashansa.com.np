import type { CatalogueRow, ProfileBook, ReaderManifest, ReadingShelf } from '../lib/types.ts';
import { goodreadsCSV, identifiers, readingShelf, shelfKeys, shelfNames } from '../lib/shelves.ts';
import { formatYear } from '../lib/book-display.ts';
import { typographicCover } from '../lib/cover.ts';
import { loadManifest } from '../lib/manifest.ts';
import { appendReaderLink } from './reader-link.ts';
import {
  moveToShelf, profile, rateBook, ready, removeFromShelf, shelfDetails, storageMode, type UndoShelf,
} from './store.ts';

const root = document.querySelector<HTMLElement>('.my-shelves')!;
const download = root.querySelector<HTMLButtonElement>('[data-download]')!;
const retry = root.querySelector<HTMLButtonElement>('[data-retry]')!;
const undo = root.querySelector<HTMLButtonElement>('[data-undo]')!;
const status = root.querySelector<HTMLElement>('[data-status]')!;
const rows = new Map<number, CatalogueRow>();
let reader: ReaderManifest | undefined;
let reverse: UndoShelf | undefined;
let undoId: number | undefined;
let busy = false;
let loading = false;
let loadRevision = 0;
let listed: ProfileBook[] = [];

function control(id: number, action: string) {
  return root.querySelector<HTMLElement>(`[data-id="${id}"] [data-action="${action}"]`);
}

function shelfTitle(book: ProfileBook, row?: CatalogueRow & {
  displayTitle?: string | null;
  titleEn?: string | null;
  englishTitle?: string | null;
}): string {
  return row?.displayTitle?.trim() || row?.titleEn?.trim() || row?.englishTitle?.trim()
    || book.title || row?.title || `Book ${book.id}`;
}

function rowView(book: ProfileBook, shelf: ReadingShelf) {
  const row = rows.get(book.id);
  const title = shelfTitle(book, row);
  const authors = row ? row.authors : book.authors;
  const year = formatYear(row ? row.year : book.year);
  const item = document.createElement('li');
  item.dataset.id = String(book.id);
  const cover = new Image(64, 96);
  cover.alt = '';
  cover.loading = 'lazy';
  cover.src = typographicCover(title, authors ?? '');
  const caption = document.createElement('div');
  caption.dir = 'auto';
  const link = document.createElement('a');
  link.href = `/book/?id=${book.id}`;
  link.textContent = title;
  const byline = document.createElement('small');
  byline.textContent = [authors, year].filter(Boolean).join(' · ');
  appendReaderLink(byline, reader, row?.work, title);
  caption.append(link, byline);
  const controls = document.createElement('div');
  controls.className = 'shelf-controls';
  const move = document.createElement('select');
  move.dataset.action = 'move';
  move.setAttribute('aria-label', `Shelf for ${title}`);
  for (const key of shelfKeys) move.add(new Option(shelfNames[key], key));
  move.value = shelf;
  const rating = document.createElement('select');
  rating.dataset.action = 'rate';
  rating.setAttribute('aria-label', `Rating for ${title}`);
  rating.add(new Option('Unrated', '0'));
  for (let i = 1; i <= 5; i++) rating.add(new Option(`${i} ${i === 1 ? 'star' : 'stars'}`, String(i)));
  rating.value = String(book.rating);
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.dataset.action = 'remove';
  remove.textContent = 'Remove';
  remove.setAttribute('aria-label', `Remove ${title}`);
  controls.append(move, rating, remove);
  item.append(cover, caption, controls);
  return item;
}

function render() {
  const focus = document.activeElement as HTMLElement | null;
  const focusId = focus?.closest<HTMLElement>('[data-id]')?.dataset.id;
  listed = profile.books.filter(book => readingShelf(book)).map(book => {
    const row = rows.get(book.id);
    return row && !book.title ? { ...book, ...shelfDetails(row) } : book;
  });
  for (const key of shelfKeys) {
    const section = root.querySelector<HTMLElement>(`[data-list="${key}"]`)!;
    const books = listed.filter(book => readingShelf(book) === key);
    section.querySelector('[data-count]')!.textContent = `(${books.length})`;
    section.querySelector<HTMLElement>('[data-empty]')!.hidden = books.length > 0;
    const items = document.createDocumentFragment();
    for (const book of books) items.append(rowView(book, key));
    section.querySelector('ul')!.replaceChildren(items);
  }
  const missing = listed.filter(book => identifiers(book).every(value => !value)).length;
  const unavailable = listed.some(book => !book.title);
  download.disabled = busy || !listed.length || unavailable;
  retry.hidden = !unavailable || loading;
  root.querySelector('[data-identifiers]')!.textContent = unavailable
    ? loading ? 'Loading book titles.' : 'Some book titles are unavailable. Download needs their titles.'
    : `${missing} ${missing === 1 ? 'row' : 'rows'} without an ISBN.`;
  undo.hidden = !reverse;
  undo.disabled = busy;
  if (focusId && focus?.dataset.action) control(Number(focusId), focus.dataset.action)?.focus();
}

async function loadTitles() {
  const ticket = ++loadRevision;
  const books = profile.books.filter(book => readingShelf(book));
  loading = true;
  try {
    if (!books.length) return;
    const manifest = await loadManifest();
    if (ticket !== loadRevision) return;
    reader = manifest.reader;
    const missing = books.filter(book => !rows.has(book.id));
    if (missing.length) {
      const { getRows } = await import('../lib/catalogue.ts');
      const found = await getRows(missing.map(book => book.id));
      if (ticket !== loadRevision) return;
      for (const [id, row] of found) rows.set(id, row);
    }
  } catch {
    // Saved shelf details remain available when catalogue files cannot load.
  } finally {
    if (ticket === loadRevision) {
      loading = false;
      render();
    }
  }
}

async function edit(target: HTMLElement) {
  if (busy) {
    render();
    return;
  }
  const action = target.dataset.action;
  const id = Number(target.closest<HTMLElement>('[data-id]')?.dataset.id);
  const book = listed.find(entry => entry.id === id);
  if (target !== undo && !book) return;
  let focusId = id;
  let focusAction = action;
  busy = true;
  try {
    let message: string;
    if (target === undo && reverse) {
      await reverse();
      focusId = undoId!;
      focusAction = 'move';
      reverse = undefined;
      message = 'Shelf change undone.';
    } else if (book) {
      const title = shelfTitle(book, rows.get(id));
      const details = book.title ? shelfDetails(book) : undefined;
      if (action === 'move' && target instanceof HTMLSelectElement) {
        const shelf = target.value as ReadingShelf;
        reverse = await moveToShelf(id, shelf, details);
        message = `${title} moved to ${shelfNames[shelf]}.`;
      } else if (action === 'rate' && target instanceof HTMLSelectElement) {
        const rating = Number(target.value);
        reverse = await rateBook(id, rating, details);
        message = rating ? `${title} rated ${rating} out of 5.` : `Rating cleared for ${title}.`;
      } else if (action === 'remove') {
        reverse = await removeFromShelf(id);
        message = `${title} removed from shelf.`;
      } else return;
      undoId = id;
    } else return;
    status.textContent = message + (storageMode === 'memory' ? ' For this visit only.' : '');
  } catch {
    status.textContent = 'Your change could not be saved. Try again.';
  } finally {
    busy = false;
    render();
    const next = focusAction && control(focusId, focusAction);
    if (next) next.focus();
    else if (!undo.hidden) undo.focus();
  }
}

root.addEventListener('change', event => {
  if (event.target instanceof HTMLSelectElement) void edit(event.target);
});
root.addEventListener('click', event => {
  if (event.target instanceof HTMLButtonElement &&
      (event.target === undo || event.target.dataset.action === 'remove')) void edit(event.target);
});
retry.onclick = () => void loadTitles();
download.onclick = () => {
  if (download.disabled) return;
  const url = URL.createObjectURL(new Blob(['\uFEFF', goodreadsCSV(listed)], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.download = 'pustak-goodreads.csv';
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

void ready.then(() => {
  document.addEventListener('pustak:profile-changed', () => void loadTitles());
  void loadTitles();
});
