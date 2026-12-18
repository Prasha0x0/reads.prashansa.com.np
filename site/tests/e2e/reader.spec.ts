import { createHash } from 'node:crypto';
import { expect, test, type APIRequestContext, type BrowserContext } from '@playwright/test';
import type { Manifest, ReaderBook, StandardEbooksSource } from '../../src/lib/types';

const work = 'OL123W';
const edition: ReaderBook = {
  schema: 1, work, title: 'The Crossing', authors: ['A. Writer'], language: 'en',
  source: {
    name: 'Standard Ebooks', url: 'https://standardebooks.org/ebooks/a-writer/the-crossing',
    repo: 'a-writer_the-crossing', commit: 'c'.repeat(40),
    license: 'CC0 1.0 for Standard Ebooks contributions; the underlying text is in the public domain in the United States',
  },
  chapters: ['Departure', 'Arrival'].map((title, index) => ({
    id: String(index), title,
    blocks: Array.from({ length: 35 }, () => ({ t: 'p', runs: [{ s: 'They walked beside the river.' }] })),
  })),
  end: {
    colophon: [{ t: 'p', runs: [{ s: 'Edition prepared for readers.' }] }],
    uncopyright: [{ t: 'p', runs: [{ s: 'Rights of the contributors.' }] }],
  },
};

async function fixture(context: BrowserContext, corrupt = false, book = edition) {
  const body = JSON.stringify(book);
  const sha256 = createHash('sha256').update(body).digest('hex');
  const record = {
    path: `shared/reader/book.${sha256.slice(0, 10)}.json`,
    bytes: Buffer.byteLength(body), sha256, title: book.title, words: 420,
  };
  const manifest = {
    schema: 1, built: 'reader-fixture', catalogue: { n: 1, files: [] },
    versions: { open: { default: true, files: {} } },
    reader: { schema: 1, books: { [work]: record }, runs: ['fixture'] },
  };
  await context.route('**/models/manifest.json', route => route.fulfill({ json: manifest }));
  await context.route(`**/models/${record.path}`, route => route.fulfill({
    contentType: 'application/json', body: corrupt ? body.replace('Arrival', 'Rivals!') : body,
  }));
  return { record, manifest };
}

async function publishedEdition(request: APIRequestContext) {
  const response = await request.get('/models/manifest.json');
  test.skip(response.status() === 404 || !response.headers()['content-type']?.includes('json'),
    'No model export is installed in public/models.');
  expect(response.ok()).toBeTruthy();
  const manifest: Manifest = await response.json();
  const books = Object.entries(manifest.reader?.books ?? {});
  test.skip(!books.length, 'The public/models release contains no reader edition.');
  return books[0];
}

test.describe('reader fixture', () => {
  test.use({ serviceWorkers: 'block' });

  test('fragment, keyboard navigation, text size and saved position', async ({ context, page }) => {
    await fixture(context);
    await page.setViewportSize({ width: 360, height: 700 });
    await page.goto(`/read/#w=${work}`);
    await expect(page.getByRole('heading', { name: 'Departure' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Text from Standard Ebooks' }))
      .toHaveAttribute('href', edition.source.url);
    await expect(page.locator('.edition-prose')).toHaveCSS('font-size', '17px');
    await page.getByLabel('Text size').selectOption('large');
    await expect(page.locator('.edition-prose')).toHaveCSS('font-size', '20px');
    await page.getByLabel('Text size').selectOption('largest');
    await expect(page.locator('.edition-prose')).toHaveCSS('font-size', '24px');
    await page.getByRole('button', { name: 'Next chapter' }).press('Enter');
    const arrival = page.getByRole('heading', { name: 'Arrival' });
    await expect(arrival).toBeFocused();
    await expect(page.getByRole('link', { name: 'Source repository commit' }))
      .toHaveAttribute('href', new RegExp(`${(edition.source as StandardEbooksSource).commit}$`));
    await expect(page.getByText('Rights of the contributors.')).toBeVisible();
    await page.evaluate(() => window.scrollTo({ top: 900, behavior: 'instant' }));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(900);
    await page.reload();
    await expect(arrival).toBeVisible();
    await expect(page.getByLabel('Text size')).toHaveValue('largest');
    await expect.poll(() => page.evaluate(() => Math.abs(window.scrollY - 900))).toBeLessThan(3);
    await page.getByRole('button', { name: 'Previous chapter' }).press('Space');
    await expect(page.getByRole('heading', { name: 'Departure' })).toBeFocused();
    await page.locator('#reader-contents summary').press('Enter');
    await page.getByRole('navigation', { name: 'Contents' }).getByRole('button', { name: 'Arrival' }).press('Enter');
    await expect(arrival).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test('front matter is reachable from Contents', async ({ context, page }) => {
    const dedication = { ...edition.chapters[0], id: 'front-matter-dedication', title: 'Dedication' };
    await fixture(context, false, { ...edition, chapters: [...edition.chapters, dedication] });
    await page.goto(`/read/#w=${work}`);
    await expect(page.locator('#reader-heading')).toHaveText('Departure');
    await page.locator('#reader-contents summary').click();
    await page.getByRole('list', { name: 'Front matter' }).getByRole('button', { name: 'Dedication' }).click();
    await expect(page.locator('#reader-heading')).toHaveText('Dedication');
    await expect(page.locator('#reader-status')).toContainText('Chapter 3 of 3');
  });

  test('Gutenberg story links and edition credit', async ({ context, page }) => {
    const source = {
      name: 'Project Gutenberg' as const, url: 'https://www.gutenberg.org/ebooks/21', ebook: 21,
      license: 'Public domain in the United States. Readers outside the United States should check the law of their country.',
    };
    await fixture(context, false, { ...edition, source });
    await page.goto(`/read/#w=${work}`);
    await expect(page.locator('#reader-heading')).toHaveText('Departure');
    await expect(page.getByRole('link', { name: 'Text from Project Gutenberg' }))
      .toHaveAttribute('href', source.url);
    await page.locator('#reader-contents summary').click();
    await page.getByRole('button', { name: 'Arrival' }).click();
    await expect(page.locator('#reader-heading')).toHaveText('Arrival');
    await page.getByRole('button', { name: 'Previous chapter' }).click();
    await expect(page.locator('#reader-heading')).toHaveText('Departure');
  });

  test('equal-length corrupt response is rejected and never stored', async ({ context, page }) => {
    const { record } = await fixture(context, true);
    await page.goto(`/read/#w=${work}`);
    await expect(page.locator('#reader-status')).toContainText('could not be verified');
    await expect(page.getByRole('link', { name: 'Back to book details' })).toHaveAttribute('href', `/book/?w=${work}`);
    expect(await page.evaluate(async path => !!await caches.match(`/models/${path}`), record.path)).toBe(false);
    await expect(page.getByRole('heading', { name: 'Departure' })).toHaveCount(0);
  });

  test('missing reader and unknown work give recovery links', async ({ context, page }) => {
    const { manifest } = await fixture(context);
    await page.goto('/read/#w=OL999W');
    await expect(page.locator('#reader-status')).toContainText('No reader edition');
    await expect(page.locator('#reader-back')).toHaveAttribute('href', '/book/?w=OL999W');
    await context.route('**/models/manifest.json', route => {
      const { reader, ...previous } = manifest;
      return route.fulfill({ json: previous });
    });
    await page.reload();
    await expect(page.locator('#reader-status')).toContainText('no reader editions');
  });
});

test('published book links to its reader without fetching the edition until opened', async ({ page, request }) => {
  const [key, selected] = await publishedEdition(request);
  const downloads: string[] = [];
  page.on('request', req => {
    if (req.url().includes('/models/shared/reader/')) downloads.push(req.url());
  });
  await page.goto(`/book/?w=${key}`);
  const read = page.getByRole('link').and(page.locator(`[href="/read/#w=${key}"]`));
  await expect(read).toBeVisible();
  await read.hover();
  expect(downloads).toEqual([]);
  await read.click();
  await expect(page.getByRole('heading', { name: selected.title, level: 1 })).toBeVisible();
});

test('opened release edition reopens in a fresh offline tab', async ({ context, page, request }) => {
  const [key, selected] = await publishedEdition(request);
  const response = await request.get('/sw.js');
  test.skip(!response.ok() || !response.headers()['content-type']?.includes('javascript'),
    'Offline navigation requires the production build with sw.js.');
  await page.goto(`/read/#w=${key}`);
  await expect(page.locator('#reader-heading')).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await context.setOffline(true);
  const offline = await context.newPage();
  await offline.goto(`/read/#w=${key}`);
  await expect(offline.getByRole('heading', { name: selected.title, level: 1 })).toBeVisible();
  await expect(offline.locator('#reader-heading')).toBeVisible();
});
