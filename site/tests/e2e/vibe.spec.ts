import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 120_000 });

test.beforeEach(async ({ request }) => {
  const manifest = await request.get('/models/manifest.json');
  test.skip(manifest.status() === 404, 'The preview has no exported model manifest.');
  expect(manifest.ok()).toBe(true);
});

async function enterMood(page: Page, words: string) {
  const input = page.getByRole('combobox', { name: 'A book you love, or what you are in the mood for' });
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
