import { expect, test } from '@playwright/test';
import { gzipSync } from 'node:zlib';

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

test('home stays idle until a reader interacts and fits the compressed page budget', async ({ page, context }) => {
  const models: string[] = [];
  const resources = new Map<string, Promise<Buffer>>();
  context.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/models/')) models.push(request.url());
  });
  page.on('response', response => {
    if (response.ok() && ['document', 'script', 'stylesheet'].includes(response.request().resourceType())) {
      resources.set(response.url(), response.body());
    }
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.evaluate(() => new Promise<void>(resolve => requestIdleCallback(() => resolve())));
  await expect(page.getByRole('combobox', { name: 'Search by book or mood' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import library' })).toBeVisible();
  await expect(page.getByText('Your file stays in this browser.', { exact: true })).toBeVisible();
  expect(models).toEqual([]);
  const bodies = await Promise.all(resources.values());
  expect(bodies.length).toBeGreaterThan(0);
  const bytes = bodies.reduce((sum, body) => sum + gzipSync(body).length, 0);
  expect(bytes).toBeLessThan(60_000);
});

const lede = 'Pick a few books you like, or import your library.';

test('first visit explains the page and offers one primary action', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await expect(page.getByText(lede, { exact: true })).toBeVisible();
  const filled = page.locator('main .primary, main button[aria-pressed="true"]').locator('visible=true');
  await expect(filled).toHaveCount(1);
  await expect(filled).toHaveAccessibleName('Import library');
  await expect(page.getByRole('button', { name: 'Search', exact: true })).not.toHaveClass(/\bprimary\b/);
});

test('first visit on a phone puts the privacy note between Import and the manual picker', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const intro = (await page.getByText(lede, { exact: true }).boundingBox())!;
  const upload = page.getByRole('button', { name: 'Import library' });
  await expect(upload).toHaveAccessibleDescription('Your file stays in this browser.');
  const action = (await upload.boundingBox())!;
  const note = (await page.locator('#import-help').boundingBox())!;
  const manual = (await page.getByRole('button', { name: 'Pick a few books' }).boundingBox())!;
  const search = (await page.locator('.find-row').boundingBox())!;
  expect(action.y).toBeGreaterThanOrEqual(intro.y + intro.height);
  expect(note.y).toBeGreaterThanOrEqual(action.y + action.height);
  expect(manual.y).toBeGreaterThanOrEqual(note.y + note.height);
  expect(search.y).toBeGreaterThanOrEqual(manual.y + manual.height);
});

test('header menus use a down chevron', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  for (const name of ['Menu', 'Settings']) {
    const glyph = await page.locator('.site-head summary', { hasText: name }).evaluate(node => ({
      before: getComputedStyle(node, '::before').content, after: getComputedStyle(node, '::after').content,
    }));
    expect(glyph).toEqual({ before: 'none', after: '""' });
  }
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
  await header.getByLabel('Theme').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.press('Escape');
  await expect(model).toBeHidden();
  await expect(toggle).toBeFocused();
});
