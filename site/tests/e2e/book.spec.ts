import { expect, test, type Page } from '@playwright/test';

test('book_page_unknown_id_shows_message', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/book/?id=999999999');
  const book = page.locator('pustak-book');
  await expect(book.getByRole('status').first()).toHaveText('This book could not be found in the catalogue.');
  await expect(book.getByRole('link', { name: 'Search books' })).toHaveAttribute('href', '/#book-search');
  await expect(book.getByRole('button', { name: 'Mark as read' })).toHaveCount(0);
  await expect(book.getByRole('button', { name: 'Want to read' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test.describe('with the catalogue', () => {
  // A service worker would hide the Wikipedia request from the route below.
  test.use({ serviceWorkers: 'block' });
  test.describe.configure({ timeout: 180_000 });

  test.beforeEach(async ({ request, context }) => {
    const response = await request.get('/models/manifest.json');
    test.skip(response.status() === 404, 'Book details require the site model export in public/models.');
    expect(response.ok()).toBeTruthy();
    await context.route(/https:\/\/(?:covers\.openlibrary\.org|[^/]*archive\.org)\//, route => route.abort());
  });

  async function openBook(page: Page, path: string) {
    await page.goto(path);
    const book = page.locator('pustak-book');
    await expect(book).toHaveAttribute('data-state', 'ready');
    for (const shelf of ['[data-cf]', '[data-text]']) {
      await expect(book.locator(`${shelf} ul`)).not.toHaveAttribute('data-pending', { timeout: 60_000 });
    }
    return book;
  }

  test('neighbour_shelves_show_one_book_per_work', async ({ page }) => {
    let displayed = 0;
    for (const id of [0, 1, 2]) {
      const book = await openBook(page, `/book/?id=${id}`);
      await expect(book.locator('[data-why]')).toBeHidden();
      await expect(book.locator('[data-status]')).toHaveText('');
      const own = await book.getAttribute('data-work');
      expect(own).toMatch(/^OL\d+W$/);
      for (const shelf of ['[data-cf]', '[data-text]']) {
        const links = book.locator(`${shelf} ul a`);
        const works = await links.evaluateAll(nodes => nodes.map(node => node.closest('li')?.dataset.work));
        await expect(book.locator(`${shelf} [role=status]`)).toHaveText(works.length ? '' : 'No related books found.');
        expect(works.length).toBeLessThanOrEqual(6);
        for (const work of works) expect(work).toMatch(/^OL\d+W$/);
        expect(works, `${shelf} on book ${id} shows the book itself`).not.toContain(own);
        expect(new Set(works).size, `${shelf} on book ${id} repeats a work`).toBe(works.length);
        displayed += works.length;
      }
    }
    expect(displayed, 'The catalogue sample must exercise a populated neighbour shelf').toBeGreaterThan(0);
  });

  test('wikipedia_summary_that_repeats_the_description_replaces_it', async ({ page, context }) => {
    let mode: 'copy' | 'other' = 'copy';
    let asked = false;
    await context.route('https://en.wikipedia.org/api/rest_v1/page/summary/**', async route => {
      asked = true;
      try {
        const handle = await page.waitForFunction(() => {
          const slot = document.querySelector('.description-slot');
          if (!slot || slot.hasAttribute('data-pending')) return null;
          return { text: document.querySelector('[data-description] details p')?.textContent ?? '' };
        });
        const { text } = await handle.jsonValue() as { text: string };
        if (!text.trim()) return await route.fulfill({ status: 404, body: '' });
        const extract = mode === 'copy' ? text : 'Zebra lighthouse quartz under a violin orbit. Marble pepper rain.';
        await route.fulfill({ json: { extract }, headers: { 'access-control-allow-origin': '*' } });
      } catch {
        await route.abort().catch(() => {});
      }
    });

    let path = '';
    for (let id = 0; id < 30 && !path; id++) {
      asked = false;
      const book = await openBook(page, `/book/?id=${id}`);
      await expect(book.locator('.description-slot')).not.toHaveAttribute('data-pending');
      const text = await book.locator('[data-description] details p').textContent();
      if (asked && text?.trim()) path = `/book/?id=${id}`;
    }
    test.skip(!path, 'No book with a Wikipedia title and a description in the first 30 rows.');

    const book = page.locator('pustak-book');
    const wiki = book.locator('[data-wiki]');
    await expect(book.locator('.description-slot [data-wiki]')).toBeVisible();
    await expect(wiki.getByRole('heading', { name: 'From Wikipedia' })).toBeVisible();
    await expect(wiki.getByRole('link', { name: 'CC BY-SA 4.0' })).toBeVisible();
    await expect(book.locator('[data-description]')).toBeHidden();
    await expect(book.getByRole('heading', { name: 'Description', exact: true })).toHaveCount(0);

    mode = 'other';
    await openBook(page, path);
    await expect(book.locator('.work-notes [data-wiki]')).toBeVisible();
    await expect(book.getByRole('heading', { name: 'Description', exact: true })).toBeVisible();
    await expect(book.getByRole('heading', { name: 'From Wikipedia' })).toBeVisible();
  });

  for (const width of [390, 1280]) {
    test(`pick_reason_and_facts_fit_the_header_at_${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const reason = `Similar to ${'x'.repeat(68)}📚 shelf`;
      const book = await openBook(page, `/book/?id=0#${new URLSearchParams({ why: reason })}`);
      const why = book.locator('[data-why]');
      await expect(why).toHaveText(`In your picks: similar to ${'x'.repeat(68)}📚`);
      const lines = await why.evaluate(node => {
        const style = getComputedStyle(node);
        const line = parseFloat(style.lineHeight) || 1.3 * parseFloat(style.fontSize);
        return node.getBoundingClientRect().height / line;
      });
      expect(lines).toBeLessThan(1.5);

      const facts = book.locator('[data-facts]');
      test.skip(!await facts.isVisible(), 'Book 0 has no year and no subjects.');
      const identity = (await book.locator('.work-identity').boundingBox())!;
      const box = (await facts.boundingBox())!;
      if (width >= 1280) expect(box.x).toBeGreaterThanOrEqual(identity.x + identity.width);
      else expect(box.y).toBeGreaterThanOrEqual(identity.y + identity.height);
    });
  }
});
