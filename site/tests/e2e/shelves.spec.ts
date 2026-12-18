import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const books = [
  { id: 20, title: '=पहाड़, "घर"', authors: '+Writer', isbn: '014032724X',
    year: 1988, shelf: 'to-read', source: 'import', rating: 4 },
  { id: 21, title: '@River', authors: '-Writer', shelf: 'current', source: 'pick' },
  { id: 22, title: 'Last light', authors: 'B', isbn13: '9780306406157',
    shelf: 'read', source: 'import', rating: 5 },
];

async function seed(page: Page) {
  await page.goto('/shelves/');
  await expect(page.getByText('0 rows without an ISBN.')).toBeVisible();
  await page.evaluate(async books => {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('pustak');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('reader', 'readwrite');
        tx.objectStore('reader').put({ books, updated: '' }, 'profile');
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
  }, books);
  await page.reload();
  await expect(page.getByText('1 row without an ISBN.')).toBeVisible();
}

test('move, rate by keyboard, remove, undo and reload a migrated book', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await seed(page);
  const title = books[0].title;
  const move = page.getByLabel(`Shelf for ${title}`);
  const rating = page.getByLabel(`Rating for ${title}`);
  await expect(move).toHaveValue('to_read');
  await expect(rating).toHaveValue('4');
  await move.selectOption('current');
  await expect(page.getByRole('heading', { name: 'Currently reading (2)' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('moved to Currently reading');
  await move.selectOption('read');
  await expect(page.getByRole('status')).toContainText('moved to Read');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(move).toHaveValue('current');
  await expect(rating).toHaveValue('4');
  await rating.focus();
  await rating.press('ArrowUp');
  await expect(page.getByRole('status')).toContainText('rated 3 out of 5');
  await page.getByRole('button', { name: `Remove ${title}` }).click();
  await expect(move).toHaveCount(0);
  const undo = page.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeFocused();
  await undo.press('Enter');
  await expect(page.getByRole('status')).toHaveText('Shelf change undone.');
  await page.reload();
  await expect(move).toHaveValue('current');
  await expect(rating).toHaveValue('3');
  await expect(page.getByRole('link', { name: title, exact: true })).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test('download UTF-8 Goodreads rows with literal identifiers and protected cells', async ({ page }) => {
  await seed(page);
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Goodreads CSV' }).click();
  const download = await waiting;
  expect(download.suggestedFilename()).toBe('pustak-goodreads.csv');
  const csv = await readFile((await download.path())!, 'utf8');
  expect(csv.replace(/^\uFEFF/, '')).toBe([
    'Title,Author,ISBN,ISBN13,My Rating,Exclusive Shelf',
    `"'=पहाड़, ""घर""",'+Writer,014032724X,,4,to-read`,
    "'@River,'-Writer,,,0,currently-reading",
    'Last light,B,,9780306406157,5,read',
    '',
  ].join('\r\n'));
});

test('a failed shelf write restores the control and count', async ({ page }) => {
  await seed(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      const request = put.call(this, value, key);
      if (key === 'profile') this.transaction.abort();
      return request;
    };
  });
  const move = page.getByLabel(`Shelf for ${books[0].title}`);
  await move.selectOption('read');
  await expect(page.getByRole('status')).toContainText('could not be saved');
  await expect(move).toHaveValue('to_read');
  await expect(page.getByRole('heading', { name: 'Want to read (1)' })).toBeVisible();
});

test('a book page can save, move and open its shelf', async ({ page, request, context }) => {
  test.skip((await request.get('/models/manifest.json')).status() === 404,
    'The book page needs a local catalogue export.');
  await context.route(/^https:\/\/(?:covers\.openlibrary\.org|en\.wikipedia\.org)\//, route => route.abort());
  await page.goto('/book/?id=0');
  const book = page.locator('pustak-book');
  await book.getByRole('button', { name: 'Want to read', exact: true }).click();
  await expect(book.locator('[data-status]')).toHaveText('Saved to Want to read.');
  await book.getByRole('button', { name: 'Currently reading', exact: true }).click();
  await expect(book.locator('[data-status]')).toHaveText('Saved to Currently reading.');
  await expect(book.locator('[data-shelf="current"]')).toHaveAttribute('aria-pressed', 'true');
  const title = await book.locator('[data-title]').innerText();
  await book.getByRole('link', { name: 'View shelf' }).click();
  await expect(page.getByLabel(`Shelf for ${title}`)).toHaveValue('current');
  await expect(page.getByLabel(`Rating for ${title}`)).toHaveValue('0');
});
