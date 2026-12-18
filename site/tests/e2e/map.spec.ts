import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', hasTouch: true });

interface RecordEntry {
  path: string;
  bytes: number;
  sha256: string;
}
interface TestManifest {
  catalogue: { n: number };
  versions: Record<string, { default: boolean; files: Record<string, RecordEntry[]> }>;
}

async function manifest(request: APIRequestContext): Promise<TestManifest> {
  const response = await request.get('/models/manifest.json');
  test.skip(response.status() === 404, 'No local model release at /models/manifest.json (404).');
  expect(response.ok()).toBeTruthy();
  return response.json();
}

function selected(m: TestManifest) {
  const entry = Object.entries(m.versions).find(([, version]) => version.default);
  if (!entry) throw new Error('Manifest is missing its default version');
  return entry;
}

async function drawn(page: Page, n: number) {
  await page.goto('/map/');
  await page.getByRole('button', { name: 'Explore the map', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__pustakMap?.count)).toBe(n);
}

test('static_preview_loads_no_map_data_before_interaction', async ({ page, context, request }) => {
  const m = await manifest(request);
  const parts = new Set(Object.values(m.versions).flatMap(model =>
    (model.files.map ?? []).filter(file => !file.path.endsWith('.png')).map(file => `/models/${file.path}`)));
  expect(parts.size).toBeGreaterThan(0);
  const downloads: string[] = [];
  context.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (parts.has(path)) downloads.push(path);
  });

  await page.goto('/map/');
  const image = page.locator('#map-fallback');
  await expect(image).toBeVisible();
  await expect(page.getByRole('button', { name: 'Explore the map', exact: true })).toBeVisible();
  await expect(page.locator('[data-labels] button:visible').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(downloads).toEqual([]);
  expect(await page.evaluate(() => window.__pustakMap)).toBeUndefined();

  const stage = page.locator('[data-stage]');
  const before = await stage.boundingBox();
  await page.getByRole('searchbox', { name: 'Find a book' }).focus();
  await expect.poll(() => page.evaluate(() => window.__pustakMap?.count)).toBe(m.catalogue.n);
  await expect(image).toBeHidden();
  await expect(page.locator('#taste-map')).toBeVisible();
  expect(downloads.length).toBeGreaterThan(0);
  expect(await stage.boundingBox()).toEqual(before);
});

for (const query of ['book=0', 'search=history']) {
  test(`map_activates_from_url_${query}`, async ({ page, request }) => {
    const m = await manifest(request);
    await page.goto(`/map/?${query}`);
    await expect.poll(() => page.evaluate(() => window.__pustakMap?.count)).toBe(m.catalogue.n);
  });
}

test('map_draws_n_points', async ({ page, request }) => {
  const m = await manifest(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await drawn(page, m.catalogue.n);
  const labels = page.locator('[data-labels] button:visible');
  await expect(labels).not.toHaveCount(0);
  expect(await labels.count()).toBeLessThanOrEqual(3);
  await labels.first().tap();
  await expect(page.locator('[data-selected]')).toBeVisible();
  await expect(page.locator('[data-book] strong')).toHaveText(/\S/);
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.getByText('Clusters and book counts').click();
  await expect(page.locator('[data-clusters] li').first()).toBeVisible();
});

test('tap_selects_book_before_opening', async ({ page, request }) => {
  const m = await manifest(request);
  const record = selected(m)[1].files.map.find(file => file.path.endsWith('.bin'))!;
  const response = await request.get(`/models/${record.path}`);
  expect(response.ok()).toBeTruthy();
  const binary = await response.body();
  await drawn(page, m.catalogue.n);
  const canvas = page.locator('#taste-map');
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  const scale = 0.92 * Math.min(box.width, box.height) / 65535;
  const x = (id: number) => box.x + box.width / 2 + (binary.readUInt16LE(32 + id * 6) - 32767.5) * scale;
  const y = (id: number) => box.y + box.height / 2 - (binary.readUInt16LE(34 + id * 6) - 32767.5) * scale;
  const labels = await page.locator('[data-labels] button:visible').evaluateAll(elements =>
    elements.map(el => el.getBoundingClientRect().toJSON() as DOMRectInit));
  let point = 0;
  while (point < m.catalogue.n && labels.some(label =>
    Math.round(x(point)) >= label.x! && Math.round(x(point)) <= label.x! + label.width! &&
    Math.round(y(point)) >= label.y! && Math.round(y(point)) <= label.y! + label.height!)) point++;
  expect(point).toBeLessThan(m.catalogue.n);
  const tapX = Math.round(x(point));
  const tapY = Math.round(y(point));
  let nearest = 0;
  let best = Infinity;
  for (let id = 0; id < m.catalogue.n; id++) {
    const distance = (x(id) - tapX) ** 2 + (y(id) - tapY) ** 2;
    if (distance < best) {
      nearest = id;
      best = distance;
    }
  }
  await page.touchscreen.tap(tapX, tapY);
  const detail = page.locator('[data-book]');
  await expect(detail.locator('strong')).toHaveText(/\S/);
  await expect(detail.locator(':scope > p')).toHaveText(/\S/);
  await expect(detail.locator('summary')).toContainText('books');
  await expect(detail.locator('details p')).not.toBeEmpty();
  const open = detail.getByRole('link', { name: 'Open book' });
  await expect(open).toHaveAttribute('href', `/book/?id=${nearest}`);
  await open.click();
  await expect(page).toHaveURL(new RegExp(`/book/\\?id=${nearest}$`));
});

test('reader_books_highlighted', async ({ page, request }) => {
  const m = await manifest(request);
  await drawn(page, m.catalogue.n);
  const setBooks = (ids: number[]) => page.evaluate(ids => {
    const books = ids.map(id => ({ id, rating: 4, shelf: 'read', source: 'pick' }));
    document.dispatchEvent(new CustomEvent('pustak:profile-changed', {
      detail: { books, updated: new Date(0).toISOString() },
    }));
  }, ids);
  await setBooks([0, 0, m.catalogue.n]);
  await expect.poll(() => page.evaluate(() => window.__pustakMap?.highlighted)).toBe(1);
  await setBooks([]);
  await expect.poll(() => page.evaluate(() => window.__pustakMap?.highlighted)).toBe(0);
});

test('no_webgl2_shows_static_png', async ({ page, request }) => {
  const [version, model] = selected(await manifest(request));
  expect(model.files.map_png).toHaveLength(1);
  const [record] = model.files.map_png;
  const path = `/models/${record.path}`;
  expect(responseStatus(await request.get(path))).toBe(200);
  const response = await request.get(path);
  const bytes = await response.body();
  expect(record.path).toBe(`${version}/map.${record.sha256.slice(0, 10)}.png`);
  expect(bytes.length).toBe(record.bytes);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(record.sha256);
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = new Proxy(original, {
      apply(target, canvas, args) {
        return args[0] === 'webgl2' ? null : Reflect.apply(target, canvas, args);
      },
    });
  });
  await page.goto('/map/');
  const image = page.locator('#map-fallback');
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute('src', path);
  expect(await image.evaluate(el => [(el as HTMLImageElement).naturalWidth, (el as HTMLImageElement).naturalHeight]))
    .toEqual([1024, 1024]);
  const explore = page.getByRole('button', { name: 'Explore the map', exact: true });
  if (await page.evaluate(() => typeof WebGL2RenderingContext !== 'undefined')) {
    await explore.click();
  }
  await expect(explore).toBeHidden();
  await expect(image).toBeVisible();
  await expect(page.locator('#taste-map')).toBeHidden();
  expect(await page.evaluate(() => window.__pustakMap)).toBeUndefined();
});

function responseStatus(response: { status(): number }) {
  return response.status();
}
