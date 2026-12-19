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

test('ranked cards are ready before subject matching and ignore older replies', async ({ page, request }) => {
  test.setTimeout(120_000);
  const manifest = await request.get('/models/manifest.json');
  test.skip(manifest.status() === 404, 'Mood matching requires the exported encoder.');
  expect(manifest.ok()).toBe(true);

  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage;
    let previous: number | undefined;
    let current: number | undefined;
    Worker.prototype.postMessage = function (message, options?: any) {
      if (message?.type === 'encode') {
        previous = current;
        current = message.request;
        if (previous !== undefined) {
          this.dispatchEvent(new MessageEvent('message', {
            data: { type: 'error', request: previous, what: 'obsolete query' },
          }));
        }
      }
      if (message?.type === 'subjects') {
        const books = message.books.map((book: { id: number }, index: number) => ({
          id: book.id,
          subjects: index === 0 ? ['railway engineering', 'family sagas']
            : index === 1 ? [] : [''],
        }));
        const dataset = document.documentElement.dataset;
        dataset.subjectBatches = (dataset.subjectBatches ?? '') + `${books.length},`;
        if (previous !== undefined) {
          this.dispatchEvent(new MessageEvent('message', {
            data: { type: 'matches', request: previous, matches: [{ id: books[0].id, label: 'Stale' }] },
          }));
        }
        window.addEventListener('release-subjects', () => {
          original.call(this, { ...message, books }, options);
        }, { once: true });
        return;
      }
      original.call(this, message, options);
    };
  });

  await page.goto('/');
  const input = page.getByRole('combobox', { name: 'Search by book or mood' });
  const option = page.getByRole('option', { name: 'Find books in this mood', exact: true });
  const cards = page.locator('#mood-results article');
  const status = page.locator('pustak-vibe [role=status]');
  const labels = cards.locator('.mood-subject');
  const release = () => page.evaluate(() => window.dispatchEvent(new Event('release-subjects')));

  await input.fill('railway engineering');
  await option.click();
  await expect(status).toHaveText('Matched by meaning, not by title', { timeout: 60_000 });
  await expect(cards.first().getByRole('link').first()).toBeVisible();
  await expect(labels).toHaveCount(0);

  await input.fill('family sagas');
  await option.click();
  await expect(cards).toHaveCount(12, { timeout: 60_000 });
  await expect(status).toHaveText('Matched by meaning, not by title');
  await expect(page.locator('html')).toHaveAttribute('data-subject-batches', '12,12,');
  await expect(labels).toHaveCount(0);
  const firstIds = await cards.evaluateAll(nodes => nodes.map(node => node.dataset.id));
  await release();
  await expect(cards.first().locator('.pick-meta + .mood-subject')).toHaveText('Matches “Family Sagas”');
  await expect(labels).toHaveCount(1);

  await page.getByRole('button', { name: 'Show more', exact: true }).click();
  const count = await cards.count();
  expect(count).toBeGreaterThan(12);
  expect(count - 12).toBeLessThanOrEqual(12);
  await expect(page.locator('html')).toHaveAttribute('data-subject-batches', `12,12,${count - 12},`);
  await expect(labels).toHaveCount(1);
  await release();
  await expect(cards.nth(12).locator('.mood-subject')).toHaveText('Matches “Family Sagas”');
  await expect(labels).toHaveCount(2);
  expect((await cards.evaluateAll(nodes => nodes.map(node => node.dataset.id))).slice(0, 12)).toEqual(firstIds);
});
