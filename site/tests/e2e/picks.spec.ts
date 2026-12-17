import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const example = fileURLToPath(new URL('../../../examples/goodreads_library_export.csv', import.meta.url));
const cards = (page: Page) => page.locator('.picks-grid article');
const order = (page: Page) => cards(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('data-id')));

test.beforeEach(async ({ request, context }) => {
  const response = await request.get('/models/manifest.json');
  test.skip(response.status() === 404, 'Real picks require the site model export in public/models.');
  expect(response.ok()).toBeTruthy();
  await context.route(/https:\/\/(?:covers\.openlibrary\.org|[^/]*archive\.org)\//, route => route.abort());
});

async function importExample(page: Page) {
  await page.goto('/');
  await page.evaluate(() => customElements.whenDefined('pustak-import').then(() => true));
  await page.getByLabel('Library export').setInputFiles(example);
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
  await expect(cards(page).first()).toBeVisible();
}

async function manage(page: Page) {
  const button = page.getByRole('button', { name: 'Manage library' });
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}

async function backup(page: Page) {
  await manage(page);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export my data' }).click();
  return readFile((await (await download).path())!, 'utf8');
}

async function clear(page: Page) {
  await manage(page);
  await page.getByRole('button', { name: 'Delete data from this browser' }).click();
  const confirm = page.getByRole('button', { name: 'Confirm deletion' });
  await expect(confirm).toBeVisible();
  await confirm.click();
  await expect(page.getByText('Your library and settings have been deleted.')).toBeVisible({ timeout: 30_000 });
}

test.describe.configure({ timeout: 120_000 });

test('import_example_shows_picks_with_reasons', async ({ page }) => {
  await importExample(page);
  await expect(page.locator('[data-summary]')).toHaveText(/matched [1-9]\d* of \d+ books/);
  await expect(page.locator('[data-based]')).toHaveText(/Based on [1-9]\d* matched books?/);
  const why = cards(page).locator('details').filter({ has: page.locator('li') }).first();
  await why.locator('summary').click();
  const reasons = why.locator('li');
  expect(await reasons.count()).toBeLessThanOrEqual(3);
  await expect(reasons.first()).toHaveText(/\S+ \((similar in content|readers like you also read it)\)/);
});

test('show_more_preserves_order_and_focus', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await importExample(page);
  const initial = await order(page);
  const more = page.getByRole('button', { name: 'Show more picks' });
  if (await more.isHidden()) {
    expect(initial.length).toBeLessThanOrEqual(12);
    return;
  }
  expect(initial).toHaveLength(12);
  await more.click();
  expect((await order(page)).slice(0, initial.length)).toEqual(initial);
  await expect(cards(page).nth(initial.length).getByRole('link')).toBeFocused();
});

test('thumbs_down_removes_and_reorders_under_100ms', async ({ page }) => {
  await importExample(page);
  const elapsed = await page.evaluate(() => new Promise<number>((resolve, reject) => {
    const grid = document.querySelector('.picks-grid')!;
    const ids = () => [...grid.querySelectorAll('article')].map(card => card.dataset.id);
    const [voted, ...before] = ids();
    const start = performance.now();
    const observer = new MutationObserver(() => {
      const after = ids();
      if (after.includes(voted) || !after.some((id, index) => index < before.length && id !== before[index])) return;
      observer.disconnect();
      clearTimeout(timer);
      resolve(performance.now() - start);
    });
    const timer = setTimeout(() => { observer.disconnect(); reject(Error('Picks did not reorder')); }, 5000);
    observer.observe(grid, { childList: true });
    grid.querySelector<HTMLButtonElement>('[data-action=down]')!.click();
  }));
  expect(elapsed).toBeLessThan(100);
});

test('gems_slider_changes_order', async ({ page, request }) => {
  const manifest = await (await request.get('/models/manifest.json')).json();
  const versions = Object.values(manifest.versions) as { default: boolean; params: { w_gems?: number } }[];
  const model = versions.find(version => version.default);
  expect(model, 'A default version is required').toBeDefined();
  await importExample(page);
  const before = await order(page);
  const range = page.getByLabel('Familiar ... Hidden gems');
  await range.press('End');
  await expect(range).toHaveAttribute('aria-valuetext', 'Hidden gems');
  await expect(page.locator('output[for=gems]')).toHaveText('100%');
  test.skip((model!.params.w_gems ?? 0) <= 0, 'The default release has no positive w_gems to change ranking.');
  await expect.poll(() => order(page)).not.toEqual(before);
});

test('clear_profile_removes_everything', async ({ page }) => {
  await importExample(page);
  await page.evaluate(() => caches.open('pustak-model-deletion-test').then(() => true));
  await clear(page);
  await expect(cards(page)).toHaveCount(0);
  const remaining = await page.evaluate(async () => ({
    databases: (await indexedDB.databases()).map(info => info.name),
    caches: (await caches.keys()).filter(name => name.startsWith('pustak-')),
  }));
  expect(remaining.databases).not.toContain('pustak');
  expect(remaining.caches).toEqual([]);
  await page.reload();
  await expect(page.locator('pustak-profile > details > summary')).toHaveText('Your books (0)');
});

test('export_profile_json_roundtrip', async ({ page }) => {
  await importExample(page);
  const first = await backup(page);
  await clear(page);
  await page.getByLabel('Library export').setInputFiles({
    name: 'pustak-library.json', mimeType: 'application/json', buffer: Buffer.from(first, 'utf8'),
  });
  await expect(page.locator('pustak-import [role=status]')).toHaveText('Your library has been restored.');
  expect(JSON.parse(await backup(page))).toEqual(JSON.parse(first));
});

test('starting_shelves_shown_before_input', async ({ page, context }) => {
  const requests: string[] = [];
  context.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/models/')) requests.push(request.url());
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  const first = page.locator('pustak-shelves .shelf a').first();
  await expect(first).toBeVisible();
  await expect(page.locator('.picks-panel')).toBeHidden();
  expect(requests).toEqual([]);
  await first.click();
  await expect(page.getByRole('heading', { name: 'Your picks' })).toBeVisible();
  await expect(cards(page).first()).toBeVisible({ timeout: 90_000 });
});

test('thin_profile_notice_shown', async ({ page }) => {
  await page.goto('/');
  const text = 'Book Id,Title,Author,ISBN,ISBN13,My Rating,Exclusive Shelf\n1,Unknown sample book,Fictional author,,,0,read\n';
  await page.getByLabel('Library export').setInputFiles({
    name: 'thin.csv', mimeType: 'text/csv', buffer: Buffer.from(text),
  });
  await expect(page.getByText('A few books to go on.', { exact: false })).toBeVisible({ timeout: 90_000 });
});

test('messy_row_renders', async ({ page, context, request }) => {
  const manifest = await (await request.get('/models/manifest.json')).json();
  const files = manifest.catalogue.files as { path: string; sha256: string; bytes: number; start?: number }[];
  const found = files.find(file => file.start === 0 && file.path.startsWith('shared/catalogue.'));
  expect(found, 'Catalogue part zero is required').toBeDefined();
  const file = found!;
  const response = await request.get(`/models/${file.path}`);
  expect(response.ok()).toBeTruthy();
  const rows = await response.json();
  const title = 'पहाडको यात्रामा भेटिएका कथाहरू';
  const row = rows[0];
  row[2] = title;
  row[3] = '';
  row[4] = row[5] = null;
  const body = Buffer.from(JSON.stringify(rows), 'utf8');
  file.sha256 = createHash('sha256').update(body).digest('hex');
  file.bytes = body.length;
  file.path = `shared/catalogue.${file.sha256.slice(0, 10)}.0.json`;
  await context.route('**/models/manifest.json', route => route.fulfill({ json: manifest }));
  await context.route(`**/models/${file.path}`, route => route.fulfill({ body, contentType: 'application/json' }));
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/');
  await page.evaluate(async id => {
    await customElements.whenDefined('pustak-picks');
    document.dispatchEvent(new CustomEvent('pustak:picks', {
      detail: { picks: [{ id, score: 1, reasons: [] }], pass: 1, thin: true },
    }));
  }, row[0]);
  const card = cards(page).first();
  await expect(card.getByRole('link')).toHaveText(title);
  await expect(card.getByText('Author unknown')).toBeVisible();
  await expect(card.locator('img')).toHaveAttribute('src', /^data:image\/svg/);
  expect(await card.evaluate(node => node.getBoundingClientRect().right)).toBeLessThanOrEqual(320);
});

test('private_mode_without_indexeddb_still_works', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', {
    get() { throw new DOMException('Storage blocked', 'SecurityError'); },
  }));
  await importExample(page);
  await expect(page.locator('[data-mode]')).toContainText('in memory for this visit');
  expect(JSON.parse(await backup(page)).profile.books.length).toBeGreaterThan(0);
});

test('no_external_requests_setting', async ({ page, context }) => {
  await page.goto('/');
  await manage(page);
  await page.getByLabel('No external requests').check();
  const origin = new URL(page.url()).origin;
  const thirdParties: string[] = [];
  context.on('request', request => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.origin !== origin) thirdParties.push(url.origin);
  });
  await page.getByLabel('Library export').setInputFiles(example);
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
  await cards(page).first().getByRole('link').click();
  await expect(page).toHaveURL(/\/book\/\?w=/);
  await page.waitForLoadState('networkidle');
  expect(thirdParties).toEqual([]);
});

test('keyboard_only_flow', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => customElements.whenDefined('pustak-import').then(() => true));
  async function tabTo(selector: string) {
    const target = page.locator(selector).first();
    for (let step = 0; step < 600; step++) {
      if (await target.evaluate(node => node === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw Error(`Tab did not reach ${selector}`);
  }
  await tabTo('pustak-import button');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }),
    page.keyboard.press('Enter'),
  ]);
  await chooser.setFiles(example);
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
  await tabTo('[data-manage]');
  await page.keyboard.press('Enter');
  await tabTo('pustak-profile > details > summary');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-books] select').first()).toBeVisible();
  await tabTo('[data-books] select');
  await page.keyboard.press('Home');
  await page.keyboard.press('End');
  await tabTo('.picks-grid [data-action=up]');
  await page.keyboard.press('Enter');
  await tabTo('.picks-grid [data-action=book]');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/book\/\?w=OL/);
});
