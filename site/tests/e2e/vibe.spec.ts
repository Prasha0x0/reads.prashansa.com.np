import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ request }) => {
  const manifest = await request.get('/models/manifest.json');
  test.skip(manifest.status() === 404, 'The preview has no exported model manifest.');
  expect(manifest.ok()).toBe(true);
});

async function enterMood(page: Page, words: string) {
  await page.goto('/');
  const input = page.locator('pustak-search input:not([type=hidden]), main input[type=search]').first();
  await input.fill(words);
  const button = page.getByRole('button', { name: 'Find books in this mood' });
  await expect(button).toBeVisible();
  return button;
}

test('vibe_loads_only_on_first_use', async ({ page, context }) => {
  const queryPaths: string[] = [];
  context.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/^\/models\/[^/]+\/query\//.test(path)) queryPaths.push(path);
  });
  const submit = await enterMood(page, 'a slow mystery in the mountains');
  expect(queryPaths).toEqual([]);
  await submit.click();
  await expect(page.locator('pustak-vibe li a').first()).toBeVisible({ timeout: 60000 });
  expect(queryPaths.some(path => /\/emb\.[^.]+\.bin$/.test(path))).toBe(true);
  expect(new Set(queryPaths.map(path => path.split('/')[2])).size).toBe(1);
  const first = [...queryPaths];
  await submit.click();
  await expect(page.locator('pustak-vibe [role=status]')).toHaveText('Matched by meaning, not by title');
  expect(queryPaths).toEqual(first);
});

test('nepali_query_returns_results', async ({ page }) => {
  const button = await enterMood(page, 'पहाडमा हराएको यात्रीको कथा');
  await button.click();
  await expect(page.locator('pustak-vibe [role=status]')).toHaveText(
    'Matched by meaning, not by title', { timeout: 60000 });
  await expect(page.locator('pustak-vibe li a').first()).toHaveAttribute('href', /^\/book\/\?w=OL/);
});
