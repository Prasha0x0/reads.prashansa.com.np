import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 120_000 });

test.beforeEach(async ({ request }) => {
  const manifest = await request.get('/models/manifest.json');
  test.skip(manifest.status() === 404, 'The preview has no exported model manifest.');
  expect(manifest.ok()).toBe(true);
});

async function enterMood(page: Page, words: string) {
  const input = page.getByRole('combobox', { name: 'Search by book or mood' });
  await input.fill(words);
  const option = page.getByRole('option', { name: 'Find books in this mood', exact: true });
  await expect(option).toBeVisible({ timeout: 30_000 });
  return option;
}

test('vibe_loads_only_on_first_use', async ({ page, context }) => {
  const queryPaths: string[] = [];
  context.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/^\/models\/[^/]+\/query\//.test(path)) queryPaths.push(path);
  });
  await page.goto('/');
  const submit = await enterMood(page, 'a slow mystery in the mountains');
  expect(queryPaths).toEqual([]);
  await submit.click();
  await expect(page.locator('pustak-vibe li a').first()).toBeVisible({ timeout: 60_000 });
  expect(queryPaths.some(path => /\/emb\.[^.]+\.bin$/.test(path))).toBe(true);
  expect(new Set(queryPaths.map(path => path.split('/')[2])).size).toBe(1);
  const first = [...queryPaths];
  await (await enterMood(page, 'a quiet journey through a forgotten valley')).click();
  await expect(page.locator('pustak-vibe [role=status]')).toHaveText(
    'Matched by meaning, not by title', { timeout: 60_000 });
  await expect(page.locator('pustak-vibe li a').first()).toBeVisible();
  expect(queryPaths).toEqual(first);
});

test('nepali_query_returns_results', async ({ page }) => {
  await page.goto('/');
  const option = await enterMood(page, 'पहाडमा हराएको यात्रीको कथा');
  await option.click();
  await expect(page.locator('pustak-vibe [role=status]')).toHaveText(
    'Matched by meaning, not by title', { timeout: 60_000 });
  await expect(page.locator('pustak-vibe li a').first()).toHaveAttribute('href', /^\/book\/\?w=OL/);
});

test('mood cards keep their order when more are shown and clearing restores the shelves', async ({ page }) => {
  await page.goto('/');
  const shelves = page.getByRole('region', { name: 'Starting shelves' });
  await expect(shelves).toBeVisible();
  const words = 'a slow mystery in the mountains about a family returning to a forgotten village';
  await (await enterMood(page, words)).click();

  const mood = page.locator('pustak-vibe');
  await expect(page.getByRole('heading', { level: 1, name: `Books for “${words}”`, exact: true })).toBeVisible();
  await expect(mood.getByRole('status')).toHaveText('Matched by meaning, not by title', { timeout: 60_000 });
  await expect(shelves).toBeHidden();
  const cards = mood.locator('ol.picks-grid > li > article');
  await expect(cards).toHaveCount(12);
  await expect(cards.locator('.jacket img[data-cover]')).toHaveCount(12);
  await expect(cards.first().locator('.jacket img')).toHaveAttribute(
    'src', /^(?:data:image\/svg\+xml|https:\/\/covers\.openlibrary\.org\/b\/id\/)/);
  await expect(cards.first().locator('.pick-title')).toHaveText(/\S/);
  await expect(cards.first().locator('.pick-meta')).toHaveText(/\S/);
  await expect(mood.locator('.pick-reason')).toHaveCount(0);

  const ids = () => cards.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-id')));
  const firstPage = await ids();
  const more = mood.getByRole('button', { name: 'Show more', exact: true });
  await more.focus();
  await more.press('Enter');
  await expect(cards.nth(12).getByRole('link')).toBeFocused();
  expect((await ids()).slice(0, 12)).toEqual(firstPage);
  await expect(more).toBeHidden();

  await page.getByRole('combobox', { name: 'Search by book or mood' }).fill('');
  await expect(mood).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Pick a book you liked' })).toBeVisible();
  await expect(shelves).toBeVisible();
});

test('mood heading replaces personal picks and the library status until cleared or dismissed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.locator('#home-shelf-0 a[data-shelf-id]').first().click();
  const personal = page.getByRole('heading', { level: 1, name: 'Your picks', exact: true });
  const library = page.locator('[data-manage]');
  await expect(personal).toBeVisible();
  await expect(library).toBeVisible();
  const libraryLabel = await library.innerText();
  const search = page.getByRole('combobox', { name: 'Search by book or mood' });
  const back = page.locator('.reader-line').getByRole('button', { name: 'Back to your picks' });

  for (const dismiss of ['clear', 'back']) {
    const words = 'a quiet mystery in the mountains';
    await (await enterMood(page, words)).click();
    await expect(page.getByRole('heading', { level: 1, name: `Books for “${words}”`, exact: true })).toBeVisible();
    await expect(back).toBeVisible();
    await expect(search).toBeEditable();
    await expect(personal).toBeHidden();
    await expect(library).toBeHidden();
    await expect(page.locator('pustak-vibe li a').first()).toBeVisible({ timeout: 60_000 });

    if (dismiss === 'clear') await search.fill('');
    else await back.click();
    await expect(search).toHaveValue('');
    await expect(personal).toBeVisible();
    await expect(library).toHaveText(libraryLabel);
    await expect(library).toBeVisible();
    await expect(back).toBeHidden();
    await expect(page.locator('pustak-vibe')).toBeHidden();
  }
});
