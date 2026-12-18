import type { CatalogueRow, ReadingShelf } from '../lib/types.ts';
import { readingShelf, shelfNames } from '../lib/shelves.ts';
import { moveToShelf, profile, ready, removeFromShelf, shelfDetails, storageMode, type UndoShelf } from './store.ts';

export async function bindBookShelves(root: HTMLElement, row: CatalogueRow, signal: AbortSignal) {
  const group = root.querySelector<HTMLElement>('[data-actions]')!;
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Your shelf');
  const read = group.querySelector<HTMLButtonElement>('[data-shelf="read"]')!;
  const current = document.createElement('button');
  current.type = 'button';
  current.dataset.shelf = 'current';
  read.before(current);
  const link = document.createElement('a');
  link.href = '/shelves/';
  link.className = 'button';
  link.textContent = 'View shelf';
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = 'Remove from shelf';
  const undo = document.createElement('button');
  undo.type = 'button';
  undo.textContent = 'Undo';
  group.append(link, remove, undo);
  const buttons = group.querySelectorAll<HTMLButtonElement>('button[data-shelf]');
  const status = root.querySelector<HTMLElement>('[data-status]')!;
  let reverse: UndoShelf | undefined;
  let busy = true;
  const render = () => {
    const shelf = readingShelf(profile.books.find(book => book.id === row.id));
    for (const button of buttons) {
      const key = button.dataset.shelf as ReadingShelf;
      const selected = shelf === key;
      button.setAttribute('aria-pressed', String(selected));
      button.disabled = busy;
      button.textContent = key === 'read' ? (selected ? '✓ Marked as read' : 'Mark as read') :
        selected ? `✓ Saved to ${shelfNames[key]}` : shelfNames[key];
    }
    link.hidden = remove.hidden = !shelf;
    undo.hidden = !reverse;
    remove.disabled = undo.disabled = busy;
  };
  render();
  await ready;
  if (signal.aborted) return;
  busy = false;
  render();
  document.addEventListener('pustak:profile-changed', render, { signal });
  group.addEventListener('click', async event => {
    const button = event.target;
    if (!(button instanceof HTMLButtonElement) || busy) return;
    const key = button.dataset.shelf as ReadingShelf | undefined;
    if (key && readingShelf(profile.books.find(book => book.id === row.id)) === key) return;
    busy = true;
    try {
      let message: string;
      if (button === undo && reverse) {
        await reverse();
        reverse = undefined;
        message = 'Shelf change undone.';
      } else if (button === remove) {
        reverse = await removeFromShelf(row.id);
        message = 'Removed from shelf.';
      } else if (key) {
        reverse = await moveToShelf(row.id, key, shelfDetails(row));
        message = key === 'read' ? 'Marked as read.' : `Saved to ${shelfNames[key]}.`;
      } else return;
      status.textContent = message + (storageMode === 'memory' ? ' For this visit only.' : '');
    } catch {
      status.textContent = 'Your shelf could not be saved. Try again.';
    } finally {
      busy = false;
      if (!signal.aborted) {
        render();
        (button.hidden ? (reverse ? undo : buttons[0]) : button).focus();
      }
    }
  }, { signal });
  signal.addEventListener('abort', () => {
    current.remove();
    link.remove();
    remove.remove();
    undo.remove();
  }, { once: true });
}
