import { expect, test, type Page } from '@playwright/test';

async function controlled(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

test('offline_after_first_visit', async ({ page, context }) => {
  await controlled(page);
  const pages = [];
  for (const [path, heading] of [['/', ''], ['/how/', 'How it works'], ['/about/', 'About Pustak']]) {
    const tab = path === '/' ? page : await context.newPage();
    await tab.goto(new URL(path, page.url()).href);
    const title = await tab.title();
    const h1 = heading || await tab.locator('h1').innerText();
    expect(h1.trim()).not.toBe('');
    pages.push({ tab, title, h1 });
  }
  await context.setOffline(true);
  for (const { tab, title, h1 } of pages) {
    const response = await tab.reload();
    expect(response?.status()).toBe(200);
    expect(response?.fromServiceWorker()).toBe(true);
    await expect(tab).toHaveTitle(title);
    await expect(tab.getByRole('heading', { level: 1 })).toHaveText(h1);
  }
});

test('sw_serves_new_manifest_after_deploy', async ({ page, context }) => {
  await controlled(page);
  let release = 'first';
  let disconnected = false;
  // Chromium exposes fetches made by the service worker on the browser context.
  await context.route('**/models/manifest.json', async route => {
    if (disconnected) await route.abort('internetdisconnected');
    else await route.fulfill({
      json: { built: release },
      headers: { 'cache-control': 'no-store' },
    });
  });
  const read = async () => {
    const response = page.waitForResponse(r => new URL(r.url()).pathname === '/models/manifest.json');
    const built = await page.evaluate(async () =>
      (await (await fetch('/models/manifest.json', { cache: 'no-store' })).json()).built);
    expect((await response).fromServiceWorker()).toBe(true);
    return built;
  };
  expect(await read()).toBe('first');
  release = 'second';
  expect(await read()).toBe('second');
  disconnected = true;
  expect(await read()).toBe('second');
});

test('about_lists_credits_and_caveat', async ({ page }) => {
  await page.goto('/about/#goodreads');
  await expect(page.locator('#goodreads')).toContainText('academic use only');
  await expect(page.locator('article')).toContainText('goodbooks-10k');
  await expect(page.getByRole('link', { name: 'Request a removal' })).toHaveAttribute('href', /template=removal\.yml/);
});
