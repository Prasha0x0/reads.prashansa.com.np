import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const example = fileURLToPath(new URL('../../../examples/goodreads_library_export.csv', import.meta.url));
const cards = (page: Page) => page.locator('.picks-grid article');
const order = (page: Page) => cards(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('data-id')));

test.beforeEach(async ({ request, context }) => {
  const response = await request.get('/models/manifest.json');
  test.skip(response.status() === 404, 'Real picks require the site model export in public/models.');
  expect(response.ok()).toBeTruthy();
  // Keep book-cover hotlinks off the public network during the tests.
  await context.route(/https:\/\/(?:covers\.openlibrary\.org|[^/]*archive\.org)\//, route => route.abort());
});

async function importExample(page: Page) {
  await page.goto('/');
  await page.getByLabel('Library export').setInputFiles(example);
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
  await expect(cards(page).first()).toBeVisible();
}

async function backup(page: Page) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export my data' }).click();
  return readFile((await (await download).path())!, 'utf8');
}

async function clear(page: Page) {
  await page.getByRole('button', { name: 'Delete everything' }).click();
  await page.getByRole('button', { name: 'Confirm deletion' }).click();
  await expect(page.getByText('Your library and settings have been deleted.')).toBeVisible();
}

test.describe.configure({ timeout: 120_000 });

test('import_example_shows_picks_with_reasons', async ({ page }) => {
  await importExample(page);
  await expect(page.locator('[data-summary]')).toHaveText(/matched [1-9]\d* of \d+ books/);
  const why = cards(page).locator('details').filter({ has: page.locator('li') }).first();
  await why.locator('summary').click();
  const reasons = why.locator('li');
  expect(await reasons.count()).toBeLessThanOrEqual(3);
  await expect(reasons.first()).toHaveText(/\S+ \((similar in content|readers like you also read it)\)/);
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

test('gems_slider_changes_order', async ({ page }) => {
  await importExample(page);
  const before = await order(page);
  await page.getByLabel('Familiar ... Hidden gems').press('End');
  await expect.poll(() => order(page)).not.toEqual(before);
  await expect(page.locator('output[for=gems]')).toHaveText('100%');
});

test('clear_profile_removes_everything', async ({ page }) => {
  await importExample(page);
  await clear(page);
  await expect(cards(page)).toHaveCount(0);
  const keys = await page.evaluate(() => new Promise<IDBValidKey[]>((resolve, reject) => {
    const open = indexedDB.open('pustak');
    open.onsuccess = () => {
      const db = open.result;
      const keys = db.transaction('reader').objectStore('reader').getAllKeys();
      keys.onsuccess = () => { db.close(); resolve(keys.result); };
      keys.onerror = () => reject(keys.error);
    };
    open.onerror = () => reject(open.error);
  }));
  expect(keys).toEqual([]);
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
  await expect(page.getByText('Your library has been restored.')).toBeVisible();
  expect(JSON.parse(await backup(page))).toEqual(JSON.parse(first));
});

test('starting_shelves_shown_before_input', async ({ page, context }) => {
  const requests: string[] = [];
  context.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/models/')) requests.push(request.url());
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(page.locator('pustak-shelves .shelf a').first()).toBeVisible();
  expect(requests).toEqual([]);
});

test('thin_profile_notice_shown', async ({ page }) => {
  await page.goto('/');
  const text = 'Book Id,Title,Author,ISBN,ISBN13,My Rating,Exclusive Shelf\n1,Unknown sample book,Fictional author,,,0,read\n';
  await page.getByLabel('Library export').setInputFiles({
    name: 'thin.csv', mimeType: 'text/csv', buffer: Buffer.from(text),
  });
  await expect(page.getByText('A few books to go on.', { exact: false })).toBeVisible({ timeout: 90_000 });
});

test('messy_row_renders', async ({ page, request }) => {
  const manifest = await (await request.get('/models/manifest.json')).json();
  const files = Object.values(manifest.catalogue.files).flat() as { path: string }[];
  let found: { id: number; title: string } | undefined;
  for (const file of files.filter(file => /(?:^|\/)catalogue\./.test(file.path))) {
    const part = await (await request.get(`/models/${file.path}`)).json();
    for (const row of Array.isArray(part) ? part : part.rows) {
      const [id, , title, authors, , coverId] = Array.isArray(row)
        ? row : [row.id, row.work, row.title, row.authors, row.year, row.coverId];
      if (!authors?.length && !(coverId > 0) && /\p{Script=Devanagari}/u.test(title)) {
        found = { id, title };
        break;
      }
    }
    if (found) break;
  }
  expect(found, 'The catalogue fixture needs a Devanagari work without author or cover').toBeDefined();
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/');
  await page.evaluate(id => {
    document.dispatchEvent(new CustomEvent('pustak:picks', {
      detail: { picks: [{ id, score: 1, reasons: [] }], pass: 1, thin: true },
    }));
  }, found!.id);
  const card = cards(page).first();
  await expect(card.getByRole('link')).toHaveText(found!.title);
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
  async function tabTo(selector: string) {
    const target = page.locator(selector).first();
    for (let step = 0; step < 600; step++) {
      if (await target.evaluate(node => node === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw Error(`Tab did not reach ${selector}`);
  }
  await tabTo('pustak-import button');
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  await (await chooser).setFiles(example);
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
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
