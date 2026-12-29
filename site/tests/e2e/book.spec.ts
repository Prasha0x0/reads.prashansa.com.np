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
      const seen = new Set<string | undefined>();
      for (const shelf of ['[data-cf]', '[data-text]']) {
        const links = book.locator(`${shelf} ul a`);
        const works = await links.evaluateAll(nodes => nodes.map(node => node.closest('li')?.dataset.work));
        await expect(book.locator(`${shelf} [role=status]`)).toHaveText(works.length ? '' : 'No related books found.');
        expect(works.length).toBeLessThanOrEqual(6);
        for (const work of works) {
          expect(work).toMatch(/^OL\d+W$/);
          expect(seen.has(work), `Book ${id} repeats ${work}`).toBe(false);
          seen.add(work);
        }
        expect(works, `${shelf} on book ${id} shows the book itself`).not.toContain(own);
        displayed += works.length;
      }
    }
    expect(displayed, 'The catalogue sample must exercise a populated neighbour shelf').toBeGreaterThan(0);
  });

  test('wikipedia_summary_that_repeats_the_description_replaces_it', async ({ page, context }) => {
    await page.goto('/about/');
    await page.getByLabel('Allow external cover and summary requests').check();
    await expect(page.locator('#request-state')).toContainText('Requests are on');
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
      const whyParam = new URLSearchParams({ why: 'Because you rated Pride and Prejudice 4 stars' });
      const book = await openBook(page, `/book/?id=0#${whyParam}`);
      const why = book.locator('[data-why]');
      await expect(why).toBeVisible();
      await expect(why).toHaveText('You rated Pride and Prejudice 4 stars');
      await expect(why).toHaveCSS('white-space', 'normal');
      await expect(why).toHaveCSS('text-overflow', 'clip');
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const metrics = await why.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const tops = new Set(Array.from(range.getClientRects(), rect => Math.round(rect.top)));
        return {
          lines: tops.size,
          overflowX: node.scrollWidth - node.clientWidth,
          overflowY: node.scrollHeight - node.clientHeight,
        };
      });
      expect(metrics.lines).toBeGreaterThan(0);
      expect(metrics.lines).toBeLessThanOrEqual(2);
      expect(metrics.overflowX).toBeLessThanOrEqual(1);
      expect(metrics.overflowY).toBeLessThanOrEqual(1);

      const identity = (await book.locator('.work-identity').boundingBox())!;
      const actions = (await book.locator('[data-actions]').boundingBox())!;
      if (width === 390) expect(actions.y).toBeGreaterThanOrEqual(identity.y + identity.height - 1);
      const facts = await book.locator('[data-facts]').boundingBox();
      if (facts) {
        if (width >= 1280) expect(facts.x).toBeGreaterThanOrEqual(identity.x + identity.width - 1);
        else expect(facts.y).toBeGreaterThanOrEqual(actions.y + actions.height - 1);
      }
    });
  }
});

test('the starting shelf and detail heading use the same English catalogue title', async ({page}) => {
  await page.goto('/lab/');
  const link = page.getByRole('link', {name:'The Namesake', exact:true}).first();
  const href = await link.getAttribute('href');
  await page.goto(href!);
  await expect(page.getByRole('heading',{name:'The Namesake',level:1})).toBeVisible();
  await expect(page.locator('[data-alternate-title]')).toContainText('El Buen Nombre');
});
