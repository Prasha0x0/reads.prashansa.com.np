import { expect, test, type FileChooser, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const example = fileURLToPath(new URL('../../../examples/goodreads_library_export.csv', import.meta.url));
const cards = (page: Page) => page.locator('pustak-picks .picks-grid article');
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
  const button = page.locator('[data-manage]');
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

for (const width of [390, 1280]) {
  test(`pick reasons open without moving neighbouring books at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await importExample(page);
    const summary = await page.locator('[data-summary]').textContent();
    const counts = /^matched (\d+) of (\d+) books$/.exec(summary ?? '');
    expect(counts).toBeTruthy();
    const [found, total] = [Number(counts![1]), Number(counts![2])];
    await expect(page.locator('[data-manage]')).toHaveAccessibleName(found < total
      ? `${found} of ${total} books found · See the ${total - found} not found`
      : `${found} books found · Library`);
    const card = cards(page).filter({
      has: page.locator('.pick-reason', { hasText: /^(Often read with|Similar to|Because you rated) / }),
    }).first();
    const why = card.getByRole('button', { name: 'Why this pick' });
    await why.scrollIntoViewIfNeeded();
    const before = await why.boundingBox();
    const votes = [card.getByRole('button', { name: 'More like this' }), card.getByRole('button', { name: 'Less like this' })];
    await expect(votes[0]).toHaveAttribute('title', 'More like this');
    await expect(votes[1]).toHaveAttribute('title', 'Less like this');
    const [up, down] = await Promise.all(votes.map(vote => vote.boundingBox()));
    const right = await card.evaluate(node => node.getBoundingClientRect().right);
    for (const box of [before!, up!, down!]) {
      expect(box.height).toBeCloseTo(44, 0);
      expect(box.y).toBeCloseTo(before!.y, 0);
    }
    expect(up!.x).toBeGreaterThanOrEqual(before!.x + before!.width);
    expect(down!.x + down!.width).toBeLessThanOrEqual(right + 0.5);
    const gaps = await cards(page).evaluateAll(nodes => nodes.map(node =>
      node.querySelector('.pick-meta')!.getBoundingClientRect().top - node.querySelector('h3')!.getBoundingClientRect().bottom));
    for (const gap of gaps) expect(gap).toBeLessThan(6);

    const positions = () => cards(page).evaluateAll(nodes => nodes.map(node => {
      const { x, y } = node.getBoundingClientRect();
      return [x, y];
    }));
    const beforePositions = await positions();
    const cardLine = await card.locator('.pick-reason').innerText();
    expect(cardLine).toMatch(/^(?:Because you rated .+ [45] stars|Often read with .+|Similar to .+)$/);
    const panel = page.getByRole('dialog', { name: await card.getByRole('link').first().innerText() });
    await why.click();
    await expect(panel).toBeVisible();
    await expect(why).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.locator('p').first()).toHaveText(
      /^(?:Readers who shelved .+ often shelved this book|Close in subject and description to .+)\.$/);
    await expect(panel.getByText(cardLine, { exact: true })).toHaveCount(0);
    const bounds = (await panel.boundingBox())!;
    if (width === 390) expect(bounds.y + bounds.height).toBeCloseTo(900, 0);
    else expect(bounds.width).toBeCloseTo(320, 0);
    expect(await why.boundingBox()).toEqual(before);
    expect(await positions()).toEqual(beforePositions);
    if (width === 390) await panel.getByRole('button', { name: 'Close' }).click();
    else await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(why).toBeFocused();
    await expect(why).toHaveAttribute('aria-expanded', 'false');
    await expect(card.locator('.pick-reason')).toHaveText(cardLine);
  });
}

test('one shelf book explains at most two of the first six picks', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => document.addEventListener('pustak:picks', event => {
    (window as unknown as { lastPicks: unknown }).lastPicks = (event as CustomEvent).detail;
  }));
  await importExample(page);
  type Book = { id: number; rating: number; shelf: string; source: string };
  const books: Book[] = JSON.parse(await backup(page)).profile.books;
  const loved = books.find(book => book.source === 'import' && book.rating === 5 && book.shelf !== 'dnf');
  const other = books.find(book => book !== loved && book.shelf !== 'dnf' && (book.rating === 0 || book.rating === 3));
  expect(loved && other, 'The example needs a 5 star book and an unrated or 3 star book').toBeTruthy();
  await page.evaluate(([strong, weak]) => {
    const last = (window as unknown as { lastPicks: { picks: { id: number }[] } }).lastPicks;
    const picks = last.picks.slice(0, 10).map((pick, index) => ({
      id: pick.id,
      score: 1,
      reasons: [
        { book: weak, kind: 'cf', amount: .5 },
        { book: strong, kind: index === 4 ? 'cf' : 'text', amount: .9 },
        { book: weak, kind: 'text', amount: .2 },
      ],
    }));
    document.dispatchEvent(new CustomEvent('pustak:picks', { detail: { ...last, picks } }));
  }, [loved!.id, other!.id]);

  const lines = cards(page).locator('.pick-reason');
  const generic = 'Selected from your reading profile';
  const ratedPattern = /^Because you rated (.+) 5 stars$/;
  const coReadingPattern = /^Often read with (.+)$/;
  await expect.poll(async () => (await lines.allTextContents()).slice(0, 6)).toEqual([
    expect.stringMatching(ratedPattern), expect.stringMatching(ratedPattern),
    expect.stringMatching(coReadingPattern), expect.stringMatching(coReadingPattern), generic, generic,
  ]);
  const firstSix = (await lines.allTextContents()).slice(0, 6);
  const rated = firstSix[0];
  const coReading = firstSix[2];
  const strongTitle = ratedPattern.exec(rated)![1];
  const supportingTitle = coReadingPattern.exec(coReading)![1];
  expect(firstSix).toEqual([rated, rated, coReading, coReading, generic, generic]);
  await expect(lines.nth(6)).toHaveText(rated);

  // Cards three and five have exhausted different card-line choices. Both dialogs still
  // explain the largest contribution and name the book behind the two weaker signals once.
  const panel = page.getByRole('dialog');
  for (const [index, basis] of [
    [2, `Close in subject and description to ${strongTitle}.`],
    [4, `Readers who shelved ${strongTitle} often shelved this book.`],
  ] as const) {
    await cards(page).nth(index).getByRole('button', { name: 'Why this pick' }).click();
    await expect(panel.locator('p')).toHaveText([
      basis, `Other matches from your shelf include ${supportingTitle}.`,
    ]);
    await panel.getByRole('button', { name: 'Close' }).click();
    await expect(lines.nth(index)).toHaveText(firstSix[index]);
  }

  // Read the immediate vote order before the scorer can replace these fixture reasons.
  const reordered = await page.locator('pustak-picks').evaluate(host => {
    host.querySelector<HTMLButtonElement>('[data-action=down]')!.click();
    return Array.from(host.querySelectorAll('.pick-reason'), line => line.textContent).slice(0, 6);
  });
  expect(reordered).toEqual([rated, rated, coReading, coReading, generic, generic]);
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
  await expect(cards(page).nth(initial.length).getByRole('link').first()).toBeFocused();
});

test('thumbs_down_removes_and_reorders_under_100ms', async ({ page }) => {
  await importExample(page);
  const count = await page.locator('[data-based]').innerText();
  const elapsed = await page.evaluate(() => new Promise<number>((resolve, reject) => {
    const grid = document.querySelector('pustak-picks .picks-grid')!;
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
  await expect(page.locator('.vote-receipt')).toContainText('Less like this selected');
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeFocused();
  await undo.click();
  await expect(undo).toBeHidden();
  await expect(page.locator('[data-based]')).toHaveText(count);
});

test('gems_slider_changes_order', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const manifest = await (await request.get('/models/manifest.json')).json();
  const versions = Object.values(manifest.versions) as { default: boolean; params: { w_gems?: number } }[];
  const model = versions.find(version => version.default);
  expect(model, 'A default version is required').toBeDefined();
  await importExample(page);
  const before = await order(page);
  const adjust = page.getByRole('button', { name: 'Adjust picks' });
  const range = page.getByRole('slider', { name: 'Popularity', includeHidden: true });
  await expect(page.locator('#gems')).toBeHidden();
  await adjust.click();
  await expect(page.getByRole('slider', { name: 'Variety' })).toBeVisible();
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
  await expect(page.locator('[data-manage]')).toBeHidden();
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
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/', { waitUntil: 'networkidle' });
  const shelves = page.locator('pustak-shelves .shelf');
  const shelf = shelves.first();
  const first = shelf.locator('a').first();
  await expect(first).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Pick a book you liked' })).toBeVisible();
  await expect(page.locator('[data-manage]')).toBeHidden();
  await expect(page.locator('.picks-panel')).toBeHidden();
  await expect(shelf.locator('img').first()).toHaveAttribute('loading', 'eager');
  await expect(page.locator('pustak-shelves .shelf ~ .shelf img:not([loading="lazy"])')).toHaveCount(0);
  const search = (await page.locator('.find-row').boundingBox())!;
  const upload = (await page.getByRole('button', { name: 'Import library' }).boundingBox())!;
  const manual = (await page.getByRole('button', { name: 'Pick a few books' }).boundingBox())!;
  expect(manual.y).toBeCloseTo(upload.y, 0);
  expect(manual.x).toBeGreaterThanOrEqual(upload.x + upload.width);
  expect(upload.x).toBeGreaterThanOrEqual(search.x + search.width);
  expect(upload.y).toBeLessThan(search.y + search.height);
  expect(requests).toEqual([]);
  const rule = shelf.locator('details p');
  await expect(rule).toBeHidden();
  await shelf.getByText('How these are chosen').click();
  await expect(rule).toBeVisible();
  await first.click();
  await expect(page.getByRole('heading', { name: 'Your picks' })).toBeVisible();
  await expect(cards(page).first()).toBeVisible({ timeout: 90_000 });
});

test('phone shelf expands in place with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const shelf = page.locator('pustak-shelves .shelf').first();
  const items = shelf.locator('.cover-grid > li');
  const toggle = shelf.getByRole('button', { name: 'Show all 6' });
  await expect(items.locator('visible=true')).toHaveCount(2);
  const left = (await items.nth(0).boundingBox())!;
  const right = (await items.nth(1).boundingBox())!;
  expect(right.y).toEqual(left.y);
  expect(right.x).toBeGreaterThan(left.x);
  expect(right.x + right.width).toBeLessThanOrEqual(360);
  await toggle.press('Enter');
  await expect(items.locator('visible=true')).toHaveCount(6);
  await expect(items.nth(2).getByRole('link').first()).toBeFocused();
  await shelf.getByRole('button', { name: 'Show fewer' }).press('Enter');
  await expect(toggle).toBeFocused();
  await expect(items.nth(2)).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(items.last()).toBeVisible();
  await expect(toggle).toBeHidden();
});

test('thin_profile_notice_shown', async ({ page }) => {
  await page.goto('/');
  const text = 'Book Id,Title,Author,ISBN,ISBN13,My Rating,Exclusive Shelf\n1,Unknown sample book,Fictional author,,,0,read\n';
  await page.getByLabel('Library export').setInputFiles({
    name: 'thin.csv', mimeType: 'text/csv', buffer: Buffer.from(text),
  });
  await expect(page.getByText('A few books to go on.', { exact: false })).toBeVisible({ timeout: 90_000 });
  const library = page.getByRole('button', { name: '0 of 1 book found · See the 1 not found' });
  await library.press('Enter');
  await expect(page.locator('#unmatched li')).toContainText('Unknown sample book');
  await page.keyboard.press('Tab');
  await expect(page.locator('#unmatched summary')).toBeFocused();
  await page.locator('[data-close-library]').click();
  await expect(library).toBeFocused();
  await page.reload();
  await expect(library).toBeVisible();
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', /[12]/, { timeout: 90_000 });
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
  await expect(card.getByRole('link').first()).toHaveText(title);
  await expect(card.getByText('Author unknown')).toBeVisible();
  await expect(card.locator('.pick-reason')).toHaveText('Popular with readers');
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
  await page.goto('/#settings');
  await page.getByLabel('No external requests').check();
  const origin = new URL(page.url()).origin;
  const thirdParties: string[] = [];
  context.on('request', request => {
    const url = new URL(request.url()).pathname;
    if (request.url().startsWith('http') && new URL(request.url()).origin !== origin) thirdParties.push(url);
  });
  await page.getByLabel('Library export').setInputFiles(example);
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
  await cards(page).first().getByRole('link').first().click();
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
  await page.keyboard.press('Tab');
  await page.waitForLoadState('networkidle');
  await tabTo('pustak-import button');
  let chooser: FileChooser | undefined;
  for (let attempt = 0; attempt < 2 && !chooser; attempt++) {
    await tabTo('pustak-import button');
    [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => undefined),
      page.keyboard.press('Enter'),
    ]);
  }
  if (!chooser) throw Error('Enter on the import button did not open the file dialog');
  await chooser.setFiles(example);
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
  await tabTo('[data-manage]');
  await page.keyboard.press('Enter');
  await tabTo('pustak-profile > details > summary');
  await page.keyboard.press('Enter');
  await tabTo('[data-books] select');
  await expect(page.locator('[data-books] select').first()).toBeVisible();
  await page.keyboard.press('Home');
  await page.keyboard.press('End');
  await tabTo('pustak-picks [data-action=up]');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeFocused();
  await tabTo('pustak-picks [data-action=book]');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/book\/\?w=OL/);
});

test('phone first visit offers both library actions before search', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const upload = page.getByRole('button', { name: 'Import library' });
  const manual = page.getByRole('button', { name: 'Pick a few books' });
  const search = page.locator('#book-search');
  const [first, second, third] = await Promise.all([upload.boundingBox(), manual.boundingBox(), search.boundingBox()]);
  expect(second!.y).toBeGreaterThanOrEqual(first!.y + first!.height);
  expect(third!.y).toBeGreaterThanOrEqual(second!.y + second!.height);
  await upload.focus();
  await page.keyboard.press('Tab');
  await expect(manual).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(search).toBeFocused();
  await manual.press('Enter');
  await expect(manual).toHaveAttribute('aria-pressed', 'true');
  await expect(search).toBeFocused();
  await search.fill('The Hobbit');
  const result = page.getByRole('option').filter({ hasText: /hobbit/i }).first();
  await expect(result).toBeVisible({ timeout: 30_000 });
  await result.click();
  await expect(page.getByRole('heading', { name: 'Your picks' })).toBeVisible();
  await expect(cards(page).first()).toBeVisible({ timeout: 90_000 });
});

test('list view keeps pick order, details and actions across view changes', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await importExample(page);
  const views = page.getByRole('group', { name: 'Picks view' });
  const covers = views.getByRole('button', { name: 'Covers' });
  const list = views.getByRole('button', { name: 'List' });
  const first = cards(page).first();
  const jacket = first.locator('.jacket');
  const shelfJacket = page.locator('pustak-shelves .jacket').first();
  const shelfWidth = (await shelfJacket.boundingBox())!.width;
  const coverWidth = (await jacket.boundingBox())!.width;
  const before = await order(page);
  const details = () => first.locator('.pick-title, .pick-meta, .pick-reason').allTextContents();
  const beforeDetails = await details();
  await expect(covers).toHaveAttribute('aria-pressed', 'true');
  await list.press('Enter');
  await expect(list).toHaveAttribute('aria-pressed', 'true');
  expect(await order(page)).toEqual(before);
  expect(await details()).toEqual(beforeDetails);
  expect((await jacket.boundingBox())!.width).toBeLessThan(coverWidth / 2);
  expect((await shelfJacket.boundingBox())!.width).toBe(shelfWidth);
  await expect(first.getByRole('link', { name: beforeDetails[0], exact: true })).toBeVisible();
  for (const name of ['More like this', 'Less like this']) {
    const button = first.getByRole('button', { name, exact: true });
    expect((await button.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  }
  const why = first.getByRole('button', { name: 'Why this pick' });
  await why.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(why).toBeFocused();
  await page.reload();
  await expect(list).toBeVisible({ timeout: 90_000 });
  await expect(list).toHaveAttribute('aria-pressed', 'true');
  await covers.click();
  await expect(covers).toHaveAttribute('aria-pressed', 'true');
  expect((await jacket.boundingBox())!.width).toBeCloseTo(coverWidth, 0);
});
