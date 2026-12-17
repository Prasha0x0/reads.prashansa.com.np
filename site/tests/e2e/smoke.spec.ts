import { expect, test } from '@playwright/test';

for (const path of ['/', '/book/', '/map/', '/how/', '/about/']) {
  test(`${path} opens without errors`, async ({ page }) => {
    const errors: string[] = [];
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', error => errors.push(error.message));
    const response = await page.goto(path, { waitUntil: 'networkidle' });
    expect(response?.status()).toBe(200);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('h1')).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test('unknown path serves the search link and a 404 status', async ({ page }) => {
  const response = await page.goto('/missing-shelf-page/');
  expect(response?.status()).toBe(404);
  await expect(page.locator('h1')).toHaveText('Page not found');
  await expect(page.getByRole('link', { name: 'Search for a book' })).toHaveAttribute('href', '/#book-search');
});

test('home stays idle until a reader interacts', async ({ page, context }) => {
  const models: string[] = [];
  context.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/models/')) models.push(request.url());
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.evaluate(() => new Promise<void>(resolve => requestIdleCallback(() => resolve())));
  await expect(page.getByRole('combobox', {
    name: 'A book you love, or what you are in the mood for',
  })).toBeVisible();
  expect(models).toEqual([]);
});
