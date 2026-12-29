import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

for (const width of [390, 1280]) {
  test(`starter covers stay local until the reader opts in at ${width}px`, async ({ page, request }) => {
    const manifest = await request.get('/models/manifest.json');
    test.skip(manifest.status() === 404, 'The preview has no exported model manifest.');
    expect(manifest.ok()).toBe(true);

    await page.setViewportSize({ width, height: 900 });
    await page.route('https://covers.openlibrary.org/**', route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="24"><rect width="16" height="24"/></svg>',
    }));
    const outside: string[] = [];
    page.on('request', req => {
      const url = new URL(req.url());
      if (url.protocol.startsWith('http') && url.hostname !== '127.0.0.1') outside.push(url.hostname);
    });
    await page.goto('/');
    await expect(page.locator('#external-requests')).toBeChecked();
    await expect(page.locator('#home-shelf-0 img').first()).toHaveAttribute('src', /^data:/);
    await page.goto('/book/?id=0');
    await expect(page.locator('pustak-book')).toHaveAttribute('data-state','ready');
    expect(outside).toEqual([]);
    await page.goto('/about/');
    await page.getByLabel('Allow external cover and summary requests').check();
    await expect(page.locator('#request-state')).toContainText('Requests are on');
    await page.goto('/');
    await expect(page.locator('#external-requests')).not.toBeChecked();
    const items = page.locator('#home-shelf-0 > li:visible');
    await expect(items.first()).toBeVisible();
    const top = (await items.first().boundingBox())!.y;
    let withCover = 0;
    for (const item of await items.all()) {
      if ((await item.boundingBox())!.y !== top) continue;
      const img = item.locator('img');
      await expect(img).toHaveAttribute('loading', 'eager');
      const id = Number(await img.getAttribute('data-cover'));
      if (id <= 0) continue;
      withCover++;
      await expect(img).toHaveAttribute('src', `https://covers.openlibrary.org/b/id/${id}-M.jpg?default=false`);
      await expect(img).toHaveJSProperty('naturalWidth', 16);
      await expect(img).toHaveAttribute('referrerpolicy', 'no-referrer');
    }
    expect(withCover).toBeGreaterThan(0);
    await expect(page.locator('#home-shelf-1 img').first()).toHaveAttribute('loading', 'lazy');
  });
}
