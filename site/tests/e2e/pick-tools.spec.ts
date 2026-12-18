import { expect, test, type Locator, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const example = fileURLToPath(new URL('../../../examples/goodreads_library_export.csv', import.meta.url));
test.describe.configure({ timeout: 180_000 });

async function nextRanking(page: Page) {
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-test-ranked');
    function receive(event: Event) {
      if ((event as CustomEvent).detail.pass !== 2) return;
      document.documentElement.setAttribute('data-test-ranked', 'true');
      document.removeEventListener('pustak:picks', receive);
    }
    document.addEventListener('pustak:picks', receive);
  });
}

async function importBooks(page: Page) {
  await page.goto('/');
  await page.evaluate(() => customElements.whenDefined('pustak-import').then(() => true));
  await page.getByLabel('Library export').setInputFiles(example);
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
  await expect(page.locator('pustak-picks .picks-grid article').first()).toBeVisible();
}

test.beforeEach(async ({ context, request }) => {
  const response = await request.get('/models/manifest.json');
  test.skip(response.status() === 404, 'Requires the site catalogue and model export.');
  expect(response.ok()).toBeTruthy();
  await context.route(/https:\/\/(?:covers\.openlibrary\.org|[^/]*archive\.org)\//, route => route.abort());
});

test('adjusting popularity keeps the first row of covers in the desktop viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await importBooks(page);
  const filters = page.getByRole('button', { name: 'Filters', exact: true });
  const firstCover = page.locator('pustak-picks article .jacket').first();
  const slider = page.getByRole('slider', { name: 'Popularity' });
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#pick-filters')).toBeHidden();
  await expect(firstCover).toBeInViewport({ ratio: 1 });
  await nextRanking(page);
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Hidden gems');
  await expect(page.locator('html')).toHaveAttribute('data-test-ranked', 'true', { timeout: 60_000 });
  await expect(slider).toBeInViewport();
  await expect(firstCover).toBeInViewport({ ratio: 1 });
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
});

async function contrast(button: Locator) {
  return button.evaluate(node => {
    const style = getComputedStyle(node);
    function luminance(rgb: string) {
      const channels = rgb.match(/[\d.]+/g)!.slice(0, 3).map(value => {
        const s = Number(value) / 255;
        return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
      });
      return .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2];
    }
    const text = luminance(style.color);
    const fill = luminance(style.backgroundColor);
    return (Math.max(text, fill) + .05) / (Math.min(text, fill) + .05);
  });
}

test('Covers and List expose selection and meet text contrast in both themes', async ({ page }) => {
  await importBooks(page);
  const views = page.getByRole('group', { name: 'Picks view' });
  const covers = views.getByRole('button', { name: 'Covers', exact: true });
  const list = views.getByRole('button', { name: 'List', exact: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    for (const [selected, other] of [[covers, list], [list, covers]]) {
      await selected.press('Enter');
      await expect(selected).toHaveAttribute('aria-pressed', 'true');
      await expect(other).toHaveAttribute('aria-pressed', 'false');
      await expect(selected).toBeFocused();
      await expect.poll(() => contrast(selected)).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('year filters persist and clearing restores the unfiltered ranking', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await importBooks(page);
  const cards = page.locator('pustak-picks .picks-grid article');
  const ids = () => cards.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-id')));
  const before = await ids();
  const filters = page.getByRole('button', { name: 'Filters', exact: true });
  const count = page.locator('[data-filter-count]');
  await expect(count).toBeHidden();
  await expect(page.locator('[data-manage]')).toBeVisible();
  await filters.click();
  const year = page.getByRole('checkbox', { name: 'Before 1900', exact: true });
  await expect(year).toBeVisible({ timeout: 60_000 });
  const language = page.getByRole('combobox', { name: 'Available edition language' });
  await expect(language).toBeVisible();
  const names = await page.locator('#pick-language-options option').evaluateAll(nodes =>
    nodes.map(node => (node as HTMLOptionElement).value));
  expect(new Set(names).size).toBe(names.length);
  const genres = await page.getByRole('group', { name: 'Genre', exact: true }).locator('label').allTextContents();
  expect(new Set(genres.map(name => name.toLowerCase())).size).toBe(genres.length);
  expect(genres.length).toBeLessThanOrEqual(12);
  await nextRanking(page);
  await year.check();
  await expect(page.locator('html')).toHaveAttribute('data-test-ranked', 'true', { timeout: 60_000 });
  await expect(cards.first()).toBeVisible();
  await expect(count).toBeVisible();
  await expect.poll(async () => (await cards.locator('.pick-meta').allTextContents())
    .every(line => {
      const match = / · (\d+)\b/.exec(line);
      return Boolean(match && Number(match[1]) < 1900);
    })).toBe(true);
  await page.reload();
  const remove = page.getByRole('button', { name: 'Remove Year filter Before 1900' });
  await expect(remove).toBeVisible({ timeout: 90_000 });
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('pustak-picks')).toHaveAttribute('data-pass', '2', { timeout: 90_000 });
  await nextRanking(page);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-test-ranked', 'true', { timeout: 60_000 });
  await expect(remove).toHaveCount(0);
  await expect.poll(ids).toEqual(before);

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(count).toBeVisible();
  await filters.click();
  await expect(year).toBeVisible({ timeout: 60_000 });
  await expect(year).not.toBeChecked();
  await language.fill('English');
  await page.getByRole('button', { name: 'Add language' }).click();
  const english = page.getByRole('button', { name: 'Remove Available edition language filter English' });
  await expect(english).toBeVisible();
  await filters.click();
  await expect(language).toBeHidden();
  await english.click();
  await expect(english).toHaveCount(0);
});

test('a public shortlist contains only selected work keys and opens in a clean browser', async ({
  page, browser,
}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: (text: string) => { document.documentElement.dataset.copied = text; } },
  }));
  await importBooks(page);
  await page.getByRole('button', { name: 'Share a list', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Share a list' });
  await expect(dialog).toBeVisible();
  const boxes = dialog.getByRole('checkbox');
  await expect(boxes.nth(1)).toBeVisible();
  const total = await boxes.count();
  const count = Math.min(10, total);
  for (let i = 0; i < count; i++) await boxes.nth(i).check();
  if (total > 10) await expect(boxes.nth(10)).toBeDisabled();
  const keys = await boxes.evaluateAll(nodes => nodes.filter(node => (node as HTMLInputElement).checked)
    .map(node => (node as HTMLInputElement).value));
  const preview = await dialog.getByRole('list', { name: 'Public preview' }).locator('li').allTextContents();
  expect(preview).toHaveLength(count);
  await dialog.getByRole('button', { name: 'Copy link' }).click();
  await expect(dialog.getByRole('status')).toHaveText('List link copied.');
  const url = new URL((await page.locator('html').getAttribute('data-copied'))!);
  expect(url.href).toBe(`${new URL(page.url()).origin}/list/#w=${keys.join(',')}`);
  for (const key of keys) expect(key).toMatch(/^OL[1-9]\d*W$/);
  const recipient = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const requests: string[] = [];
    await recipient.route(/https:\/\/(?:covers\.openlibrary\.org|[^/]*archive\.org)\//, route => route.abort());
    recipient.on('request', request => requests.push(request.url()));
    const list = await recipient.newPage();
    url.hash = `w=bad,OL999999999999999999999W,${keys[0]},${keys.join(',')}`;
    await list.goto(url.href);
    const cards = list.locator('[data-shared-books] article');
    await expect(cards).toHaveCount(count, { timeout: 90_000 });
    expect(await cards.evaluateAll(nodes => nodes.map(node => {
      const meta = node.querySelector('.pick-meta')!.cloneNode(true) as HTMLElement;
      meta.querySelector('[data-action=read]')?.remove();
      return `${node.querySelector('.pick-title')!.textContent} · ${meta.textContent?.trim()}`;
    }))).toEqual(preview);
    expect(await cards.locator('a[data-action=book]').evaluateAll(nodes => nodes.map(node => node.getAttribute('href'))))
      .toEqual(keys.map(key => `/book/?w=${key}`));
    expect(requests.filter(request => /#w=|[?&](?:w|why|query|rating|shelf)=/.test(request))).toEqual([]);
    await expect(list.locator('.pick-reason, .votes')).toHaveCount(0);
    await cards.first().getByRole('button', { name: 'Want to read', exact: true }).click();
    const saved = cards.first().getByRole('button', { name: 'Saved', exact: true });
    await expect(saved).toBeDisabled();
    await list.reload();
    await expect(saved).toBeDisabled({ timeout: 90_000 });
  } finally { await recipient.close(); }
});
