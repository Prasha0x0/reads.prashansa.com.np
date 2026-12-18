import { expect, test } from '@playwright/test';

type ShiftEntry = PerformanceEntry & { value: number; hadRecentInput: boolean };

declare global {
  interface Window {
    readLayoutShiftSum: () => number;
  }
}

test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });

for (const path of ['/map/', '/book/?w=OL1168007W']) {
  test(`mobile layout shift stays below 0.05 on ${path}`, async ({
    page, context, request, browserName, baseURL,
  }) => {
    test.skip(browserName !== 'chromium', 'Layout shift observations require Chromium.');
    test.setTimeout(120_000);
    const manifest = await request.get('/models/manifest.json');
    test.skip(manifest.status() === 404, 'Requires a local model release.');
    expect(manifest.ok()).toBeTruthy();

    await page.addInitScript(() => {
      if (!PerformanceObserver.supportedEntryTypes.includes('layout-shift')) {
        throw new Error('Chromium must support layout-shift observations');
      }
      let sum = 0;
      function record(entries: PerformanceEntry[]) {
        for (const entry of entries as ShiftEntry[]) {
          if (!entry.hadRecentInput) sum += entry.value;
        }
      }
      const observer = new PerformanceObserver(list => record(list.getEntries()));
      observer.observe({ type: 'layout-shift', buffered: true });
      window.readLayoutShiftSum = () => {
        record(observer.takeRecords());
        return sum;
      };
    });

    // Present the loading layout for at least one paint, even with a warm local server.
    let releaseManifest!: () => void;
    const painted = new Promise<void>(resolve => { releaseManifest = resolve; });
    const origin = new URL(baseURL!).origin;
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        if (url.hostname === 'en.wikipedia.org') {
          await route.fulfill({
            headers: { 'access-control-allow-origin': '*' },
            json: { extract: 'A short summary from the test fixture.' },
          });
        } else await route.abort();
        return;
      }
      if (url.pathname === '/models/manifest.json') await painted;
      await route.continue();
    });

    try {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0);
    } finally {
      releaseManifest();
    }
    await page.waitForLoadState('load');
    if (path === '/map/') {
      await expect(page.locator('#map-fallback')).toBeVisible({ timeout: 60_000 });
      await expect(page.locator('[data-labels] button:visible').first()).toBeVisible();
    } else {
      const book = page.locator('pustak-book');
      await expect(book).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
      await expect(book).toHaveAttribute('data-work', 'OL1168007W');
      await expect(book.locator('[data-pending]')).toHaveCount(0, { timeout: 60_000 });
    }

    await page.waitForLoadState('networkidle');
    const sum = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      return window.readLayoutShiftSum();
    });
    expect(sum, `Sum of unexpected layout shifts on ${path}`).toBeLessThan(0.05);

    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      const nav = page.getByRole('navigation', { name: 'Main navigation', exact: true });
      const links = await nav.getByRole('link').evaluateAll(nodes => nodes.map(node => {
        const { left, right, top } = node.getBoundingClientRect();
        return { left, right, top };
      }));
      expect(links.length).toBeGreaterThanOrEqual(2);
      const brand = (await page.locator('.site-head .brand').boundingBox())!;
      const menu = (await page.locator('.site-menu > summary').boundingBox())!;
      expect(links[0].left).toBeGreaterThanOrEqual(brand.x + brand.width - 1);
      for (const [index, link] of links.entries()) {
        expect(Math.abs(link.top - links[0].top)).toBeLessThanOrEqual(1);
        if (index) expect(link.left).toBeGreaterThanOrEqual(links[index - 1].right - 1);
      }
      expect(menu.x).toBeGreaterThanOrEqual(links[links.length - 1].right - 1);
      expect(menu.x + menu.width).toBeLessThanOrEqual(width + 1);
    }
  });
}
