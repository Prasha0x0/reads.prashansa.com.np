import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const example = fileURLToPath(new URL('../../../examples/goodreads_library_export.csv', import.meta.url));

test('Hidden gems brings at least two different books into the first six', async ({ page, request }) => {
  test.setTimeout(180_000);
  const manifest = await request.get('/models/manifest.json');
  test.skip(manifest.status() === 404, 'This test requires the site model export.');
  expect(manifest.ok()).toBeTruthy();

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route(/https:\/\/(?:covers\.openlibrary\.org|[^/]*archive\.org)\//, route => route.abort());
  await page.goto('/');
  await page.evaluate(() => customElements.whenDefined('pustak-import').then(() => true));
  await page.getByLabel('Library export').setInputFiles(example);

  const picks = page.locator('pustak-picks');
  const firstSix = () => picks.locator('.picks-grid article').evaluateAll(nodes =>
    nodes.slice(0, 6).map(node => node.getAttribute('data-id')));
  await expect(picks).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
  const popularity = page.getByRole('slider', { name: 'Popularity' });
  await expect(popularity).toHaveValue('0');
  await expect(page.getByRole('slider', { name: 'Variety' })).toHaveValue('0');
  await expect.poll(async () => (await firstSix()).length).toBe(6);
  const familiar = new Set(await firstSix());
  expect(familiar.size).toBe(6);
  expect(familiar.has(null)).toBe(false);

  // Arm the listener before the debounced input. A preview pass can have its own first six.
  await page.evaluate(() => {
    document.addEventListener('pustak:picks', function completed(event) {
      if ((event as CustomEvent).detail.pass !== 2) return;
      document.removeEventListener('pustak:picks', completed);
      document.documentElement.dataset.gemsCompleted = 'true';
    });
  });
  await popularity.press('End');
  await expect(popularity).toHaveAttribute('aria-valuetext', 'Hidden gems');
  await expect(page.locator('html')).toHaveAttribute('data-gems-completed', 'true', { timeout: 90_000 });
  await expect.poll(async () => {
    if (await picks.getAttribute('data-pass') !== '2') return 0;
    const row = await firstSix();
    if (row.length !== 6 || row.includes(null)) return 0;
    return new Set(row.filter(id => !familiar.has(id))).size;
  }).toBeGreaterThanOrEqual(2);
});
