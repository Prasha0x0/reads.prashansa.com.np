import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'allow' });

async function controlled(page: Page) {
  await page.goto('/about/');
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
  await page.keyboard.press('Tab');
  await page.waitForFunction(async () => Boolean(await navigator.serviceWorker.getRegistration()),
    undefined, { timeout: 8_000 });
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    if (!registration.active) throw Error('No active offline worker.');
    const channel = new MessageChannel();
    const status = new Promise<{ missing: string[] }>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Offline worker did not report its precache.')), 5000);
      channel.port1.onmessage = event => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(event.data);
      };
    });
    registration.active.postMessage('precache-status', [channel.port2]);
    const { missing } = await status;
    if (missing.length) throw Error(`Missing from precache: ${missing.join(', ')}`);
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

test('install caches only page shells and their direct styles and entry scripts', async ({ page }) => {
  await controlled(page);
  const paths = await page.evaluate(async () => {
    const name = (await caches.keys()).find(key => key.startsWith('pustak-site-'))!;
    return (await (await caches.open(name)).keys()).map(key => new URL(key.url).pathname);
  });
  const pages = ['/', '/book/', '/read/', '/how/', '/about/', '/map/', '/404.html'];
  expect(paths.filter(path => !path.startsWith('/_astro/')).sort()).toEqual(pages.sort());
  const assets = paths.filter(path => path.startsWith('/_astro/'));
  expect(assets.length).toBeGreaterThan(0);
  const html = await page.evaluate(async paths => (await Promise.all(paths.map(async path =>
    (await (await caches.match(path))!).text()))).join('\n'), pages);
  for (const path of assets) {
    expect(path).toMatch(/\.(?:css|m?js)$/);
    expect(html).toContain(path);
  }
});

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

test('manifest falls back only on a network failure and prunes obsolete model caches', async ({ page, context }) => {
  await controlled(page);
  let built = 'one';
  let previous: string | null = null;
  let status = 200;
  let offline = false;
  let mime = 'application/octet-stream';
  const shard = (name: string) => `shared/vec.${name}.bin`;
  await context.route('**/models/manifest.json', async route => {
    if (offline) await route.abort('internetdisconnected');
    else await route.fulfill({ status, contentType: 'application/json',
      body: JSON.stringify({ built, previous, catalogue: { files: [{ path: shard(built) }] } }) });
  });
  await context.route('**/models/shared/*.bin', route =>
    route.fulfill({ contentType: mime, body: Buffer.from([1, 2, 3]) }));
  const manifest = () => page.evaluate(async () => {
    const response = await fetch('/models/manifest.json', { cache: 'no-store' });
    return { status: response.status, built: (await response.json()).built };
  });
  const loadShard = () => page.evaluate(async path => {
    await (await fetch(`/models/${path}`, { cache: 'reload' })).arrayBuffer();
  }, shard(built));
  expect(await manifest()).toEqual({ status: 200, built: 'one' });
  await loadShard();
  previous = built;
  built = 'two';
  expect(await manifest()).toEqual({ status: 200, built: 'two' });
  await loadShard();
  previous = built;
  built = 'three';
  await manifest();
  mime = 'text/html';
  await loadShard();
  expect(await page.evaluate(async path => Boolean(await caches.match(`/models/${path}`)), shard(built))).toBe(false);
  mime = 'application/octet-stream';
  await loadShard();
  const names = await page.evaluate(() => caches.keys());
  expect(names).toContain('pustak-model-two');
  expect(names).toContain('pustak-model-three');
  expect(names).not.toContain('pustak-model-one');
  built = 'error';
  status = 503;
  expect(await manifest()).toEqual({ status, built });
  offline = true;
  expect(await manifest()).toEqual({ status: 200, built: 'three' });
});

test('about_lists_credits_and_caveat', async ({ page }) => {
  await page.goto('/about/#goodreads');
  await expect(page.locator('#goodreads')).toContainText('academic use only');
  await expect(page.locator('article')).toContainText('goodbooks-10k');
  await expect(page.locator('article')).toContainText('Open Library can see which cover images your browser requests');
  await expect(page.getByRole('link', { name: 'Request a removal' })).toHaveAttribute('href', /template=removal\.yml/);
});
