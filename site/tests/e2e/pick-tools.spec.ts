import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const example = fileURLToPath(new URL('../../../examples/goodreads_library_export.csv', import.meta.url));
test.describe.configure({ timeout: 180_000 });

async function nextRanking(page: Page) {
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-test-ranked');
    function receive(event: Event) {
      if ((event as CustomEvent).detail.pass !== 2) return;
      document.documentElement.setAttribute('data-test-ranked', 'true');
      document.removeEventListener('pustak:picks', receive);
    }
    document.addEventListener('pustak:picks', receive);
  });
}

async function importBooks(page: Page) {
  await page.goto('/');
  await page.evaluate(() => customElements.whenDefined('pustak-import').then(() => true));
  await page.getByLabel('Library export').setInputFiles(example);
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
  await expect(page.locator('pustak-picks .picks-grid article').first()).toBeVisible();
}

test.beforeEach(async ({ context, request }) => {
  const response = await request.get('/models/manifest.json');
  test.skip(response.status() === 404, 'Requires the site catalogue and model export.');
  expect(response.ok()).toBeTruthy();
  await context.route(/https:\/\/(?:covers\.openlibrary\.org|[^/]*archive\.org)\//, route => route.abort());
});

test('year filters persist and clearing restores the unfiltered ranking', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await importBooks(page);
  const cards = page.locator('pustak-picks .picks-grid article');
  const ids = () => cards.evaluateAll(nodes => nodes.map(node => node.dataset.id));
  const before = await ids();
  const adjust = page.getByRole('button', { name: 'Adjust picks', exact: true });
  await expect(adjust).toHaveAttribute('aria-controls', 'pick-adjustments');
  await adjust.click();
  await expect(adjust).toHaveAttribute('aria-expanded', 'true');
  const year = page.getByRole('checkbox', { name: 'Before 1900', exact: true });
  await expect(year).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('group', { name: 'Available edition language' })).toBeVisible();
  expect(await page.getByRole('group', { name: 'Genre', exact: true }).getByRole('checkbox').count())
    .toBeLessThanOrEqual(12);
  await nextRanking(page);
  await year.check();
  await expect(page.locator('html')).toHaveAttribute('data-test-ranked', 'true', { timeout: 60_000 });
  await expect(cards.first()).toBeVisible();
  await expect.poll(async () => (await cards.locator('.pick-meta').allTextContents())
    .every(line => {
      const match = / · (\d+)$/.exec(line);
      return Boolean(match && Number(match[1]) < 1900);
    })).toBe(true);
  await page.reload();
  const remove = page.getByRole('button', { name: 'Remove Year filter Before 1900' });
  await expect(remove).toBeVisible({ timeout: 90_000 });
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
  await nextRanking(page);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-test-ranked', 'true', { timeout: 60_000 });
  await expect(remove).toHaveCount(0);
  await expect.poll(ids).toEqual(before);

  await page.setViewportSize({ width: 1280, height: 900 });
  const popularity = page.getByRole('slider', { name: 'Popularity' });
  if (await popularity.isHidden()) await adjust.click();
  await expect(popularity).toBeVisible();
  await expect(year).toBeVisible({ timeout: 60_000 });
  await expect(year).not.toBeChecked();
});

test('a public shortlist contains only selected work keys and opens in a clean browser', async ({
  page, browser,
}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: (text: string) => { document.documentElement.dataset.copied = text; } },
  }));
  await importBooks(page);
  await page.getByRole('button', { name: 'Share a list', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Share a list' });
  await expect(dialog).toBeVisible();
  const boxes = dialog.getByRole('checkbox');
  await expect(boxes.nth(1)).toBeVisible();
  const total = await boxes.count();
  const count = Math.min(10, total);
  for (let i = 0; i < count; i++) await boxes.nth(i).check();
  if (total > 10) await expect(boxes.nth(10)).toBeDisabled();
  const keys = await boxes.evaluateAll(nodes => nodes.filter(node => (node as HTMLInputElement).checked)
    .map(node => (node as HTMLInputElement).value));
  const preview = await dialog.getByRole('list', { name: 'Public preview' }).locator('li').allTextContents();
  expect(preview).toHaveLength(count);
  await dialog.getByRole('button', { name: 'Copy link' }).click();
  await expect(dialog.getByRole('status')).toHaveText('List link copied.');
  const url = new URL((await page.locator('html').getAttribute('data-copied'))!);
  expect(url.href).toBe(`${new URL(page.url()).origin}/list/#w=${keys.join(',')}`);
  for (const key of keys) expect(key).toMatch(/^OL[1-9]\d*W$/);
  const recipient = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const requests: string[] = [];
    await recipient.route(/https:\/\/(?:covers\.openlibrary\.org|[^/]*archive\.org)\//, route => route.abort());
    recipient.on('request', request => requests.push(request.url()));
    const list = await recipient.newPage();
    url.hash = `w=bad,OL999999999999999999999W,${keys[0]},${keys.join(',')}`;
    await list.goto(url.href);
    const cards = list.locator('[data-shared-books] article');
    await expect(cards).toHaveCount(count, { timeout: 90_000 });
    expect(await cards.evaluateAll(nodes => nodes.map(node =>
      `${node.querySelector('.pick-title')!.textContent} · ${node.querySelector('.pick-meta')!.textContent}`
    ))).toEqual(preview);
    expect(await cards.locator('a').evaluateAll(nodes => nodes.map(node => node.getAttribute('href'))))
      .toEqual(keys.map(key => `/book/?w=${key}`));
    expect(requests.filter(request => /#w=|[?&](?:w|why|query|rating|shelf)=/.test(request))).toEqual([]);
    await expect(list.locator('.pick-reason, .votes')).toHaveCount(0);
    await cards.first().getByRole('button', { name: 'Save to Want to read' }).click();
    await expect(cards.first().getByRole('button', { name: 'Saved to Want to read' })).toBeDisabled();
  } finally { await recipient.close(); }
});
