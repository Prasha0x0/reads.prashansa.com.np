import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('only the starter card with a reader edition offers Read', async ({ context, page }) => {
  const work = 'OL123W';
  const title = 'The Crossing';
  const rows = [
    [0, work, title, 'A. Writer', 1890, null, 'en', [], null],
    [1, 'OL456W', 'A Second Journey', 'B. Writer', 1900, null, 'en', [], null],
  ];

  function asset(group: string, data: unknown) {
    const body = JSON.stringify(data);
    const sha256 = createHash('sha256').update(body).digest('hex');
    return {
      body,
      record: { path: `shared/${group}.${sha256.slice(0, 10)}.json`, bytes: Buffer.byteLength(body), sha256 },
    };
  }

  const catalogue = asset('catalogue', rows);
  const shelves = asset('shelves', [{ title: 'Travel', rule: 'Two journeys', ids: [0, 1] }]);
  const edition = asset('reader/book', {
    schema: 1, work, title, authors: ['A. Writer'], language: 'en',
    source: {
      name: 'Standard Ebooks', url: 'https://standardebooks.org/ebooks/a-writer/the-crossing',
      repo: 'a-writer_the-crossing', commit: 'c'.repeat(40), license: 'Public domain',
    },
    chapters: [{ id: '1', title: 'Departure', blocks: [{ t: 'p', runs: [{ s: 'They left.' }] }] }],
    end: { colophon: [], uncopyright: [] },
  });
  const manifest = {
    schema: 1, built: 'reader-card-fixture',
    catalogue: { n: rows.length, files: [{ ...catalogue.record, start: 0, rows: rows.length }, shelves.record] },
    versions: { open: { default: true, files: {} } },
    reader: { schema: 1, runs: ['fixture'], books: { [work]: { ...edition.record, title, words: 2 } } },
  };

  await context.route('**/models/manifest.json', route => route.fulfill({ json: manifest }));
  for (const file of [catalogue, shelves, edition]) {
    await context.route(`**/models/${file.record.path}`, route => route.fulfill({
      contentType: 'application/json', body: file.body,
    }));
  }

  await page.goto('/');
  // Home normally has build-time shelves. Mount the dynamic shelf renderer with the same shell.
  await page.evaluate(async () => {
    await customElements.whenDefined('starting-shelves');
    const shelf = document.createElement('starting-shelves');
    shelf.dataset.available = 'true';
    shelf.innerHTML = '<button type="button">Load starting shelves</button><p role="status"></p>';
    document.querySelector('pustak-shelves')!.replaceWith(shelf);
  });
  const shelf = page.locator('starting-shelves');
  await shelf.getByRole('button', { name: 'Load starting shelves' }).evaluate(button => {
    (button as HTMLButtonElement).click();
  });
  const cards = shelf.getByRole('listitem');
  await expect(cards).toHaveCount(2);
  const selected = cards.filter({ has: page.getByRole('link', { name: title, exact: true }) });
  const other = cards.filter({ has: page.getByRole('link', { name: 'A Second Journey', exact: true }) });
  const read = selected.getByRole('link', { name: `Read online · ${title}`, exact: true });
  await expect(read).toHaveAttribute('href', `/read/#w=${work}`);
  await expect(read).toHaveText('Read online');
  await expect(other).toHaveCount(1);
  await expect(other.locator('a[href^="/read/"]')).toHaveCount(0);
  await expect(shelf.locator('a[href^="/read/"]')).toHaveCount(1);
  const bounds = await read.boundingBox();
  expect(bounds?.width).toBeGreaterThanOrEqual(44);
  expect(bounds?.height).toBeGreaterThanOrEqual(44);
});
