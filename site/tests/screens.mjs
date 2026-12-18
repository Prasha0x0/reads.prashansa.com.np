import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const example = fileURLToPath(new URL('../../examples/goodreads_library_export.csv', import.meta.url));
const query = 'a slow, sad family saga in a mountain village';
const cards = '.picks-grid article';
const viewports = [
  { name: 'desktop', width: 1440, height: 900, density: 1 },
  { name: 'tablet', width: 820, height: 1180, density: 1 },
  { name: 'phone', width: 390, height: 844, density: 2 },
];

export function siteURL(value) {
  if (!value) throw new Error('Pass the site address with --url.');
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('--url must be an HTTP or HTTPS site address without credentials.');
  }
  return url.origin;
}

export function launchBrowser() {
  return chromium.launch({ args: ['--no-sandbox'] });
}

export async function openPage(browser, baseURL, theme, viewport, deviceScaleFactor) {
  // browser.newPage creates a fresh context, including fresh profile and theme storage.
  const page = await browser.newPage({
    baseURL, viewport, deviceScaleFactor, colorScheme: theme, reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(20_000);
  page.setDefaultNavigationTimeout(60_000);
  return page;
}

async function navigate(page, url, status = 200) {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
  if (response?.status() !== status) {
    throw new Error(`Expected HTTP ${status} at ${url}, received ${response?.status() ?? 'no response'}.`);
  }
}

export async function importPicks(page) {
  await page.waitForFunction(() => !!customElements.get('pustak-import'));
  await page.getByLabel('Library export', { exact: true }).setInputFiles(example);
  try {
    await page.locator(`pustak-picks[data-pass="2"] ${cards}`).first()
      .waitFor({ state: 'visible', timeout: 30_000 });
  } catch (cause) {
    const status = await page.locator('pustak-import').getByRole('status').allTextContents();
    throw new Error(`Pass 2 picks did not appear within 30 seconds. ${status.join(' ')}`.trim(), { cause });
  }
}

async function waitForImages(page, fullPage) {
  await page.waitForFunction(full => [...document.images].every(img => {
    const bounds = img.getBoundingClientRect();
    if (!bounds.width || !bounds.height || bounds.right <= 0 || bounds.left >= innerWidth ||
        getComputedStyle(img).visibility === 'hidden') return true;
    if (!full && (bounds.bottom <= 0 || bounds.top >= innerHeight)) return true;
    return !img.hasAttribute('data-cover-pending') && img.complete && img.naturalWidth > 0;
  }), fullPage, { timeout: 30_000 });
}

export async function capture(page, fullPage = false) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  if (fullPage) {
    const step = Math.max(1, Math.floor(page.viewportSize().height * 0.75));
    let top = 0;
    let returning = false;
    while (true) {
      const position = await page.evaluate(async y => {
        window.scrollTo({ top: y, behavior: 'instant' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { top: scrollY, bottom: document.scrollingElement.scrollHeight - innerHeight };
      }, top);
      await waitForImages(page, false);
      if (position.top >= position.bottom - 1) returning = true;
      if (returning && position.top <= 0) break;
      top = returning ? Math.max(0, position.top - step) : Math.min(position.bottom, position.top + step);
    }
  }
  await page.waitForLoadState('networkidle');
  await waitForImages(page, fullPage);
  return page.screenshot({
    type: 'png', fullPage, scale: 'device', animations: 'disabled', caret: 'hide', timeout: 60_000,
  });
}

function homePair(flow, description) {
  return [
    { flow: `${flow}-full`, description: `${description} Full page.`, fullPage: true },
    { flow: `${flow}-first`, description: `${description} First screen.`, fullPage: false },
  ];
}

async function moveSlider(page) {
  const gems = page.locator('#gems');
  if (!(await gems.isVisible())) await page.getByRole('button', { name: 'Adjust picks' }).click();
  const first = await page.locator(cards).first().elementHandle();
  try {
    await gems.press('End');
    await page.waitForFunction(previous => {
      const output = document.querySelector('output[for="gems"]');
      const current = document.querySelector('pustak-picks[data-pass="2"] .picks-grid article');
      return output?.textContent.trim() === '100%' && current && !previous.isConnected;
    }, first, { timeout: 30_000 });
  } finally {
    await first.dispose();
  }
}

async function searchVibe(page) {
  await page.waitForFunction(() => !!customElements.get('pustak-search'));
  await page.getByRole('combobox', { name: 'Search by book or mood' }).fill(query);
  const option = page.getByRole('option', { name: 'Find books in this mood', exact: true });
  await option.waitFor({ state: 'visible', timeout: 30_000 });
  await option.click();
  const vibe = page.locator('pustak-vibe');
  try {
    await vibe.getByRole('listitem').first().waitFor({ state: 'visible', timeout: 60_000 });
  } catch (cause) {
    const messages = await page.locator('pustak-search, pustak-vibe')
      .getByRole('status').allTextContents();
    throw new Error(`No vibe results appeared. ${messages.join(' ').trim()}`.trim(), { cause });
  }
}

async function readerKeys(page) {
  const response = await page.request.get('/models/manifest.json');
  try {
    if (!response.ok()) throw new Error(`HTTP ${response.status()} for /models/manifest.json.`);
    const manifest = await response.json();
    return Object.keys(manifest.reader?.books ?? {});
  } finally {
    await response.dispose();
  }
}

async function shareablePickKeys(page) {
  await page.getByRole('button', { name: 'Share a list', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Share a list' });
  const boxes = dialog.getByRole('checkbox');
  await boxes.first().waitFor({ state: 'visible' });
  return boxes.evaluateAll(nodes => nodes.map(node => node.value));
}

async function moveImportedBook(page) {
  const move = page.getByLabel(/^Shelf for /).and(
    page.locator('select:has(option:checked:not([value="current"]))'),
  ).first();
  await move.selectOption('current');
  await page.getByRole('status').filter({ hasText: 'moved to Currently reading' }).waitFor();
}

async function review(page, baseURL, flows, out, metadata, shots) {
  const modelErrors = new Set();
  const isModel = url => {
    const { origin, pathname } = new URL(url);
    return origin === baseURL && pathname.startsWith('/models/');
  };
  page.on('response', response => {
    if (isModel(response.url()) && response.status() >= 400) {
      modelErrors.add(`HTTP ${response.status()} for ${new URL(response.url()).pathname}`);
    }
  });
  page.on('requestfailed', request => {
    const reason = request.failure()?.errorText;
    if (isModel(request.url()) && reason !== 'net::ERR_ABORTED') {
      modelErrors.add(`${new URL(request.url()).pathname} failed (${reason ?? 'unknown error'})`);
    }
  });

  // A readiness failure still yields a picture of the actual empty, partial or error state.
  // A failed navigation must never label the previous page as the requested destination.
  async function record(specs, { url, status, prepare, prerequisite } = {}) {
    const target = url ? new URL(url, baseURL).href : page.url();
    const errors = [];
    let canCapture = !prerequisite;
    if (prerequisite) errors.push(prerequisite);
    if (url) modelErrors.clear();
    if (url && canCapture) {
      try {
        await navigate(page, target, status);
      } catch (error) {
        errors.push(error.message);
        canCapture = false;
      }
    }
    if (prepare && canCapture) {
      try {
        await prepare();
      } catch (error) {
        errors.push(error.message);
      }
    }
    for (const { flow, description, fullPage = true } of specs) {
      const entry = {
        flow, ...metadata, url: canCapture ? page.url() : target, description, fullPage, file: null,
      };
      const issues = [...errors];
      if (canCapture) {
        try {
          if (!fullPage) await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          const name = `${flow}-${metadata.theme}-${metadata.viewport.name}.png`;
          await writeFile(join(out, name), await capture(page, fullPage));
          entry.file = name;
        } catch (error) {
          issues.push(error.message);
        }
      }
      issues.push(...modelErrors);
      if (issues.length) {
        entry.error = issues.join('\n');
        console.error(`${flow} (${metadata.theme}, ${metadata.viewport.name}): ${entry.error}`);
      }
      shots.push(entry);
    }
    return canCapture;
  }

  const heading = () => page.getByRole('heading', { level: 1 }).first().waitFor();
  const home = await record([{ flow: 'home', description: 'Home before any interaction.' }], {
    url: '/', prepare: heading,
  });

  let firstBook;
  let firstBookTitle;
  if (flows === 'all') {
    await record(homePair('picks', 'Home after importing the example library.'), {
      prerequisite: home ? null : 'Home could not be loaded.',
      prepare: () => importPicks(page),
    });
    const first = page.locator(cards).first();
    const unavailable = home && await first.isVisible() ? null : 'The import produced no visible pick.';
    let linkError = unavailable;
    if (!unavailable) {
      try {
        const link = first.getByRole('link').first();
        const href = await link.getAttribute('href');
        if (!href) throw new Error('The first pick has no book URL.');
        firstBook = new URL(href, page.url()).href;
        firstBookTitle = (await link.innerText()).trim();
      } catch (error) {
        linkError = error.message;
      }
    }

    await record(homePair('why', 'Home with the first pick explanation open.'), {
      prerequisite: unavailable,
      prepare: async () => {
        await page.locator(cards).getByRole('button', { name: /why this pick/i }).first().click();
        await page.getByRole('dialog').first().waitFor({ state: 'visible', timeout: 10_000 });
      },
    });
    await record(homePair('gems', 'Home after moving Hidden gems to its maximum.'), {
      prerequisite: unavailable,
      prepare: async () => {
        if (await page.getByRole('dialog').first().isVisible()) await page.keyboard.press('Escape');
        await moveSlider(page);
      },
    });

    let keys = [];
    let readerError;
    try {
      keys = await readerKeys(page);
      if (!keys.length) readerError = 'The model manifest contains no reader editions.';
    } catch (error) {
      readerError = `Could not read the reader editions from the model manifest. ${error.message}`;
    }

    let listKeys = keys.slice(0, 3);
    let listError;
    if (listKeys.length < 3) {
      if (unavailable) {
        listError = unavailable;
      } else {
        try {
          const picks = await shareablePickKeys(page);
          listKeys = [...new Set([...listKeys, ...picks])].slice(0, 3);
          if (listKeys.length < 3) listError = 'Fewer than three distinct works are available to share.';
        } catch (error) {
          listError = `Could not get work keys from the share dialog. ${error.message}`;
        }
      }
    }

    await record([{ flow: 'book-first-pick', description: 'Book linked by the first imported pick.' }], {
      url: firstBook,
      prerequisite: linkError,
      prepare: async () => {
        if (firstBookTitle) await page.getByText(firstBookTitle, { exact: true }).first().waitFor();
        await page.waitForLoadState('networkidle', { timeout: 20_000 });
      },
    });
    await record([{ flow: 'shelves', description: 'Imported shelves after moving a book to Currently reading.' }], {
      url: '/shelves/', prerequisite: unavailable, prepare: () => moveImportedBook(page),
    });

    const readerURL = keys.length ? `/read/#w=${encodeURIComponent(keys[0])}` : '/read/';
    let chapterReady = false;
    await record([{ flow: 'reader', description: 'First chapter of the first published reader edition.' }], {
      url: readerURL, prerequisite: readerError,
      prepare: async () => {
        await page.locator('#reader-heading').filter({ hasText: /\S/ }).waitFor();
        chapterReady = true;
      },
    });
    await record([{ flow: 'reader-chapter', description: 'The same reader edition after two chapter advances.' }], {
      url: chapterReady ? undefined : readerURL,
      prerequisite: chapterReady ? null : readerError ?? 'The first reader chapter did not open.',
      prepare: async () => {
        const next = page.getByRole('button', { name: 'Next chapter', exact: true });
        for (let advance = 0; advance < 2; advance++) {
          if (!(await next.isVisible()) || !(await next.isEnabled())) {
            throw new Error(`Next chapter is unavailable in chapter ${advance + 1}.`);
          }
          await next.press('Enter');
          await page.locator('#reader-heading:focus').waitFor();
        }
      },
    });
    await record([{ flow: 'shared-list', description: 'Public list of three catalogue books.' }], {
      url: listError ? '/list/' : `/list/#w=${listKeys.join(',')}`,
      prerequisite: listError,
      prepare: () => page.locator('[data-shared-books] article').nth(2)
        .waitFor({ state: 'visible', timeout: 90_000 }),
    });
  }

  await record([{ flow: 'book', description: 'Book page requested with catalogue ID zero.' }], {
    url: '/book/?id=0',
    prepare: async () => {
      await heading();
      await page.waitForLoadState('networkidle', { timeout: 20_000 });
    },
  });
  await record([{ flow: 'map', description: 'Taste map of catalogue books.' }], {
    url: '/map/',
    prepare: async () => {
      const explore = page.getByRole('button', { name: 'Explore the map' });
      if (await explore.isVisible()) await explore.click();
      await page.waitForFunction(() => window.__pustakMap?.count > 0, null, { timeout: 30_000 });
    },
  });
  for (const [flow, url, status, description] of [
    ['how', '/how/', 200, 'How Pustak recommends books.'],
    ['about', '/about/', 200, 'About Pustak and its data.'],
    ['404', '/missing-page-for-design-review/', 404, 'The not-found page for an unknown address.'],
  ]) {
    await record([{ flow: 'vibe', description: `Vibe search results for "${query}".` }].slice(0, 0));
    await record([{ flow, description }], { url, status, prepare: heading });
  }
  if (flows === 'all') {
    await record([{ flow: 'vibe', description: `Vibe search results for "${query}".` }], {
      url: '/', prepare: () => searchVibe(page),
    });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: 'string' }, out: { type: 'string' },
      flows: { type: 'string', default: 'all' }, scale: { type: 'string', default: '1' },
    },
  });
  const baseURL = siteURL(values.url);
  const scale = Number(values.scale);
  if (!values.out) throw new Error('Pass the output directory with --out.');
  if (!['static', 'all'].includes(values.flows)) throw new Error('--flows must be all or static.');
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('--scale must be a positive number.');

  await mkdir(values.out, { recursive: true });
  const shots = [];
  const browser = await launchBrowser();
  try {
    for (const theme of ['light', 'dark']) {
      for (const { name, width, height, density } of viewports) {
        const deviceScaleFactor = density * scale;
        const metadata = { theme, viewport: { name, width, height, deviceScaleFactor } };
        let page;
        try {
          page = await openPage(browser, baseURL, theme, { width, height }, deviceScaleFactor);
          await review(page, baseURL, values.flows, values.out, metadata, shots);
        } catch (error) {
          shots.push({
            ...metadata, flow: 'session', url: baseURL, file: null,
            description: 'Browser session for this theme and viewport.', error: error.message,
          });
          console.error(`${theme} ${name}: ${error.message}`);
        } finally {
          await page?.close().catch(error => console.error(error.message));
          await writeFile(join(values.out, 'index.json'), `${JSON.stringify(shots, null, 2)}\n`, 'utf8');
        }
      }
    }
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
