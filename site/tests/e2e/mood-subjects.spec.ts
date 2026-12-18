import { expect, test } from '@playwright/test';
import { gzipSync } from 'node:zlib';

test.use({ serviceWorkers: 'block' });

test('cold Home HTML, styles and scripts fit the compressed budget', async ({ page }) => {
  const sizes: Promise<number>[] = [];
  page.on('response', response => {
    if (['document', 'stylesheet', 'script'].includes(response.request().resourceType())) {
      sizes.push(response.body().then(body => gzipSync(body).length));
    }
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  const bytes = (await Promise.all(sizes)).reduce((total, size) => total + size, 0);
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBeLessThan(60 * 1024);
});

test('mood cards show the strongest subject for each newly displayed page', async ({ page, request }) => {
  test.setTimeout(120_000);
  const manifest = await request.get('/models/manifest.json');
  test.skip(manifest.status() === 404, 'Mood matching requires the exported encoder.');
  expect(manifest.ok()).toBe(true);

  // Supply known subject lists at the worker boundary. Ranking, encoding,
  // cosine selection, label formatting and card rendering use the release code.
  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, options?: any) {
      if (message?.type === 'subjects') {
        const books = message.books.map((book: { id: number }, index: number) => ({
          id: book.id,
          subjects: index === 0 ? ['railway engineering', 'family sagas']
            : index === 1 ? [] : [''],
        }));
        document.documentElement.dataset.subjectBatches =
          (document.documentElement.dataset.subjectBatches ?? '') + `${books.length},`;
        message = { ...message, books };
      }
      original.call(this, message, options);
    };
  });

  await page.goto('/');
  await page.getByRole('combobox', { name: 'Search by book or mood' }).fill('family sagas');
  await page.getByRole('option', { name: 'Find books in this mood', exact: true }).click();
  const cards = page.locator('#mood-results article');
  await expect(cards).toHaveCount(12, { timeout: 60_000 });
  await expect(cards.first().locator('.pick-meta + .mood-subject')).toHaveText('Matches “Family Sagas”');
  await expect(cards.locator('.mood-subject')).toHaveCount(1);
  await expect(page.locator('html')).toHaveAttribute('data-subject-batches', '12,');
  const firstIds = await cards.evaluateAll(nodes => nodes.map(node => node.dataset.id));
  await page.getByRole('button', { name: 'Show more', exact: true }).click();
  await expect(cards.nth(12).locator('.mood-subject')).toHaveText('Matches “Family Sagas”');
  await expect(cards.locator('.mood-subject')).toHaveCount(2);
  expect((await cards.evaluateAll(nodes => nodes.map(node => node.dataset.id))).slice(0, 12)).toEqual(firstIds);
  const count = await cards.count();
  expect(count - 12).toBeLessThanOrEqual(12);
  await expect(page.locator('html')).toHaveAttribute('data-subject-batches', `12,${count - 12},`);
});
