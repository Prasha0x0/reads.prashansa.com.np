import { workIds } from '../lib/catalogue-facets.ts';
import { createManifestClient } from '../lib/manifest.ts';
import { shortlistKeys } from '../lib/shortlist.ts';
import type { CatalogueRow, ProfileBook } from '../lib/types.ts';
import { bookCard } from './book-card.ts';
import { lookup } from './catalogue.ts';
import { exportJSON, profile, ready, restore } from './store.ts';

const section = document.querySelector<HTMLElement>('[data-shared-list]')!;
const grid = section.querySelector<HTMLElement>('[data-shared-books]')!;
const status = section.querySelector<HTMLElement>('[role=status]')!;
let revision = 0;
let saving = false;

function showSaved(button: HTMLButtonElement, saved: boolean) {
  button.textContent = saved ? 'Saved' : 'Want to read';
  button.disabled = saved;
}

async function save(row: CatalogueRow, button: HTMLButtonElement) {
  if (saving) return;
  saving = true;
  grid.inert = true;
  try {
    await ready;
    const backup = JSON.parse(await exportJSON());
    const books: ProfileBook[] = backup.profile.books;
    const book = books.find(entry => entry.id === row.id);
    if (book) {
      book.shelfEdit = 'to_read';
      book.shelf = 'to_read';
    } else {
      books.push({
        id: row.id, rating: 0, shelf: 'to_read', shelfEdit: 'to_read', source: 'pick',
        title: row.title, authors: row.authors, coverId: row.coverId, year: row.year,
        isbn: row.isbn, isbn13: row.isbn13,
      });
    }
    await restore(JSON.stringify(backup), { keepSummary: true });
    showSaved(button, true);
    status.textContent = `${row.title} saved to Want to read.`;
  } catch {
    status.textContent = 'The book could not be saved. Try again.';
  } finally { saving = false; grid.inert = false; }
}

async function render() {
  const ticket = ++revision;
  grid.replaceChildren();
  status.textContent = '';
  const keys = shortlistKeys(location.hash);
  try {
    if (keys.length) {
      const manifest = await createManifestClient().loadManifest();
      const ids = await workIds(manifest, keys);
      if (ticket !== revision) return;
      if (ids.length) {
        const [rows] = await Promise.all([lookup({ kind: 'rows', ids }, manifest.built), ready]);
        if (ticket !== revision) return;
        for (const id of ids) {
          const row = rows.get(id);
          if (!row || !keys.includes(row.work)) continue;
          const { card } = bookCard({ ...row, year: null }, manifest.reader, 'h2');
          const button = document.createElement('button');
          showSaved(button, profile.books.some(book => book.id === id && (book.shelfEdit ?? book.shelf) === 'to_read'));
          button.onclick = () => void save(row, button);
          card.append(button);
          grid.append(card);
        }
      }
    }
    if (ticket === revision && !grid.childElementCount) {
      status.textContent = 'This list has no available books.';
    }
  } catch {
    if (ticket !== revision) return;
    const retry = document.createElement('button');
    retry.textContent = 'Try again';
    retry.onclick = () => void render();
    status.replaceChildren('The shared books could not load. ', retry);
  }
}
window.addEventListener('hashchange', () => void render());
void render();
