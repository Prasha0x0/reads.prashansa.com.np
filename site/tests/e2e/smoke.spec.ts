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

  test(`${path} fits a 320 px screen`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto(path, { waitUntil: 'networkidle' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}

test('unknown path serves a catalogue search and a 404 status', async ({ page }) => {
  const response = await page.goto('/missing-shelf-page/');
  expect(response?.status()).toBe(404);
  await expect(page.locator('h1')).toHaveText('Page not found');
  await expect(page.getByRole('searchbox', { name: 'Search the catalogue' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to picks' })).toHaveAttribute('href', '/');
});

test('home stays idle until a reader interacts', async ({ page, context }) => {
  const models: string[] = [];
  context.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/models/')) models.push(request.url());
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.evaluate(() => new Promise<void>(resolve => requestIdleCallback(() => resolve())));
  await expect(page.getByRole('combobox', { name: 'Search by book or mood' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import library' })).toBeVisible();
  await expect(page.getByText('Your file stays in this browser.', { exact: true })).toBeVisible();
  expect(models).toEqual([]);
});

test('header settings groups model, terms and theme', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  const header = page.locator('.site-head');
  const model = header.getByLabel('Recommendation model');
  await expect(model).toBeHidden();
  const toggle = header.locator('.reader-settings > summary');
  await toggle.press('Enter');
  await expect(model).toBeVisible();
  await expect(header.getByRole('link', { name: 'Terms', exact: true })).toBeVisible();
  await header.getByLabel('Theme').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.press('Escape');
  await expect(model).toBeHidden();
  await expect(toggle).toBeFocused();
});
