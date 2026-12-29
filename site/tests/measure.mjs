import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { siteURL } from './screens.mjs';

// DevTools Fast 4G uses adjusted throughput (bytes/s) and latency (ms).
const profile = {
  preset: 'DevTools Fast 4G',
  cpu_throttling_rate: 4,
  latency_ms: 60 * 2.75,
  download_bytes_per_second: 9_000_000 / 8 * 0.9,
  upload_bytes_per_second: 1_500_000 / 8 * 0.9,
};

const timeout = 300_000;
const queries = [
  'a slow mystery in the mountains',
  'a quiet journey through a forgotten valley',
  'friends finding hope after a difficult winter',
  'a family secret in a small coastal town',
  'an adventure among the stars',
];

function referenceFlow(raw) {
  const steps = JSON.parse(raw ?? 'null');
  if (!Array.isArray(steps) || !steps.length) {
    throw new Error('--reference needs a nonempty --flow JSON array.');
  }
  for (const step of steps) {
    const keys = Object.keys(step ?? {}).sort().join(',');
    if (!['fill,text', 'click', 'press', 'waitFor'].includes(keys)
        || Object.values(step).some(value => typeof value !== 'string')
        || !(step.fill || step.click || step.press || step.waitFor)) {
      throw new Error(`Invalid --flow step: ${JSON.stringify(step)}`);
    }
  }
  if (!steps.at(-1).waitFor) throw new Error('--flow must end with a waitFor selector.');
  return steps;
}

async function modelResponse(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url.pathname}`);
  return response;
}

async function makeImport(baseURL) {
  // Fetch in Node so preparing the input cannot warm a measured browser context.
  const root = new URL('/models/', baseURL);
  const manifest = await (await modelResponse(new URL('manifest.json', root))).json();
  if (manifest.schema !== 1) throw new Error(`Unsupported manifest schema ${manifest.schema}`);
  const files = manifest.catalogue.files;
  const parts = files.filter(file => basename(file.path).startsWith('catalogue.'))
    .sort((a, b) => a.start - b.start);
  const works = [];
  for (const part of parts) {
    const rows = await (await modelResponse(new URL(part.path, root))).json();
    for (const [id, , title, authors] of rows) {
      const author = authors.split(', ')[0].trim();
      if (author && title.trim()) works.push({ id, title, author });
    }
  }
  const stride = Math.floor(works.length / 500);
  if (!stride) throw new Error(`Need 500 works with titles and authors, found ${works.length}.`);
  const selected = Array.from({ length: 500 }, (_, index) => works[index * stride]);
  const selectedIds = new Set(selected.map(work => work.id));
  const isbns = new Map();
  for (const file of files.filter(file => basename(file.path).startsWith('isbn.'))) {
    const bytes = Buffer.from(await (await modelResponse(new URL(file.path, root))).arrayBuffer());
    const count = bytes.readUInt32LE(12);
    if (bytes.toString('ascii', 0, 8) !== 'PUSTAK01' || bytes.readUInt16LE(8) !== 5
        || bytes.readUInt16LE(10) !== 7 || bytes.readUInt32LE(16) !== 2
        || bytes.subarray(20, 32).some(byte => byte !== 0) || bytes.length !== 32 + 12 * count) {
      throw new Error(`Invalid ISBN part ${file.path}`);
    }
    for (let index = 0; index < count; index++) {
      const id = bytes.readUInt32LE(32 + 8 * count + 4 * index);
      if (!selectedIds.has(id)) continue;
      const isbn = bytes.readBigUInt64LE(32 + 8 * index);
      if (!isbns.has(id) || isbn < isbns.get(id)) isbns.set(id, isbn);
    }
  }
  const lines = ['Book Id,Title,Author,ISBN13,My Rating,Exclusive Shelf,Date Read'];
  const quote = text => `"${text.replaceAll('"', '""')}"`;
  for (const [index, { id, title, author }] of selected.entries()) {
    lines.push(['', quote(title), quote(author), isbns.get(id) ?? '', 3 + index % 3, 'read', '']
      .join(','));
  }
  return {
    name: 'goodreads_library_export.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8'),
  };
}

async function withPage(browser, baseURL, task) {
  const context = await browser.newContext({ baseURL });
  try {
    context.setDefaultTimeout(timeout);
    context.setDefaultNavigationTimeout(timeout);
    const hosts = new Set();
    let models = 0;
    context.on('request', request => {
      const url = new URL(request.url());
      if (!['http:', 'https:'].includes(url.protocol)) return;
      if (url.origin !== baseURL) hosts.add(url.hostname);
      else if (url.pathname.startsWith('/models/')) models++;
    });
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu_throttling_rate });
    await session.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: profile.latency_ms,
      downloadThroughput: profile.download_bytes_per_second,
      uploadThroughput: profile.upload_bytes_per_second,
      connectionType: 'cellular4g',
    });
    return await task({ context, page, session, hosts, modelRequests: () => models });
  } finally {
    await context.close();
  }
}

function transferCounter(session) {
  const requests = new Map();
  const totals = { shell: 0, fonts: 0, all: 0 };
  function account(type, mime, size) {
    totals.all += size;
    if (type === 'Font' || /^font\//i.test(mime)) totals.fonts += size;
    else if (['Document', 'Stylesheet', 'Script'].includes(type)
        || /^(?:text\/(?:html|css)|(?:text|application)\/(?:java|ecma)script)$/i.test(mime)) {
      totals.shell += size;
    }
  }
  function started({ requestId, request, type, redirectResponse }) {
    const prior = requests.get(requestId);
    if (prior && redirectResponse) {
      account(prior.type, redirectResponse.mimeType, Math.max(0, redirectResponse.encodedDataLength));
    }
    if (/^https?:\/\//i.test(request.url)) requests.set(requestId, { type });
    else requests.delete(requestId);
  }
  function received({ requestId, type, response }) {
    if (requests.has(requestId)) requests.set(requestId, { type, mime: response.mimeType });
  }
  function finished({ requestId, encodedDataLength }) {
    const entry = requests.get(requestId);
    if (entry) account(entry.type, entry.mime, encodedDataLength);
    requests.delete(requestId);
  }
  function failed({ requestId }) {
    requests.delete(requestId);
  }
  const events = {
    'Network.requestWillBeSent': started,
    'Network.responseReceived': received,
    'Network.loadingFinished': finished,
    'Network.loadingFailed': failed,
  };
  for (const [event, listener] of Object.entries(events)) session.on(event, listener);
  return () => {
    for (const [event, listener] of Object.entries(events)) session.off(event, listener);
    return totals;
  };
}

function checkResponse(response) {
  if (!response?.ok()) {
    throw new Error(`Navigation failed: ${response?.url()} (HTTP ${response?.status()})`);
  }
}

async function firstLoad({ page, session, modelRequests }, reference) {
  if (!reference) {
    await page.addInitScript(() => {
      const observer = new PerformanceObserver(list => {
        window.measureLCP = list.getEntries().at(-1).startTime;
      });
      observer.observe({ type: 'largest-contentful-paint', buffered: true });
    });
  }
  const stop = transferCounter(session);
  checkResponse(await page.goto('/', { waitUntil: 'networkidle' }));
  await delay(3000);
  const sizes = stop();
  if (!sizes.all) throw new Error('No HTTP transfer bytes recorded for the first navigation.');
  const metrics = { 's8.first_load_bytes': sizes.all };
  if (!reference) {
    const lcp = await page.evaluate(() => window.measureLCP);
    if (!Number.isFinite(lcp)) throw new Error('Chromium did not report LCP for /.');
    Object.assign(metrics, {
      's1.html_css_js_bytes': sizes.shell,
      's1.font_bytes': sizes.fonts,
      's1.models_requests_before_interaction': modelRequests(),
      's1.lcp_ms': lcp,
    });
  }
  return metrics;
}

async function importLibrary(page, file, full = true) {
  await page.waitForFunction(() => !!customElements.get('pustak-import'));
  const input = page.locator('pustak-import input[type=file]').first();
  await input.evaluate(input => {
    const picks = document.querySelector('pustak-picks');
    if (!picks || picks.hasAttribute('data-pass')) {
      throw new Error('Expected picks without a saved profile before import.');
    }
    const times = window.measurePicks = {};
    input.addEventListener('input', () => {
      const start = performance.now();
      const observer = new MutationObserver(() => {
        const pass = picks.getAttribute('data-pass');
        if (pass === null) return;
        const elapsed = performance.now() - start;
        times.first ??= elapsed;
        if (pass === '2') {
          times.second = elapsed;
          observer.disconnect();
        }
      });
      observer.observe(picks, { attributes: true, attributeFilter: ['data-pass'] });
    }, { once: true, capture: true });
  });
  await input.setInputFiles(file);
  const key = full ? 'second' : 'first';
  await page.waitForFunction(key => Number.isFinite(window.measurePicks[key]), key);
  return page.evaluate(() => window.measurePicks);
}

async function clearProfile(page) {
  // Unload the app and its dedicated workers before requesting database deletion.
  checkResponse(await page.goto('/robots.txt'));
  await page.evaluate(async () => {
    localStorage.clear();
    for (const { name } of await indexedDB.databases()) {
      await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error(`Deletion blocked for ${name}`));
      });
    }
  });
}

async function measureMoods(page) {
  const durations = [];
  const input = page.getByRole('combobox', { name: 'Search by book or mood' });
  const option = page.getByRole('option', { name: 'Find books in this mood', exact: true });
  for (const query of queries) {
    await input.fill(query);
    await option.waitFor({ state: 'visible' });
    await option.evaluate(node => {
      const vibe = document.querySelector('pustak-vibe');
      window.measureMood = null;
      node.addEventListener('pointerdown', () => {
        const start = performance.now();
        const observer = new MutationObserver(() => {
          const link = vibe.querySelector('li a');
          if (!link?.getClientRects().length
              || vibe.querySelector('[role=status]').textContent !== 'Matched by meaning, not by title') {
            return;
          }
          window.measureMood = performance.now() - start;
          observer.disconnect();
        });
        observer.observe(vibe, { childList: true, subtree: true });
      }, { capture: true, once: true });
    });
    await option.click();
    await page.waitForFunction(() => Number.isFinite(window.measureMood));
    durations.push(await page.evaluate(() => window.measureMood));
  }
  return durations;
}

async function firstPick(page) {
  const first = page.locator('pustak-picks[data-pass] .picks-grid article').first();
  await first.waitFor({ timeout: 120_000 });
  const book = await first.getByRole('link').first().getAttribute('href');
  const id = await first.getAttribute('data-id');
  if (!book || !/^\d+$/.test(id ?? '')) throw new Error('First pick has no book link or numeric id.');
  return { book, id };
}

// Read the first pick while the picks are on screen: a mood search replaces them, and the home
// page loads no models again until the reader interacts.
async function visitBookAndMap(page, pick) {
  const { book, id } = pick ?? await firstPick(page);
  checkResponse(await page.goto(book, { waitUntil: 'networkidle' }));
  checkResponse(await page.goto('/map/'));
  // The map shows a static preview first; the interactive map loads on this button.
  await page.getByRole('button', { name: 'Explore the map', exact: true }).click();
  await page.waitForFunction(() => window.__pustakMap?.count > 0, null, { timeout: 120_000 });
  await page.waitForLoadState('networkidle');
  return id;
}

async function offlineImport(context, page, file) {
  await clearProfile(page);
  checkResponse(await page.goto('/'));
  try {
    await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 30_000 });
    await context.setOffline(true);
    checkResponse(await page.reload());
    await importLibrary(page, file, false);
    await page.locator('pustak-picks[data-pass] .picks-grid article').first().waitFor();
    return true;
  } catch (error) {
    console.error(`Offline import failed: ${error.message}`);
    return false;
  }
}

async function siteRun(browser, baseURL, file, add) {
  const id = await withPage(browser, baseURL, async session => {
    const { page, hosts } = session;
    const initial = await firstLoad(session, false);
    for (const [key, value] of Object.entries(initial)) add(key, value);
    const cold = await importLibrary(page, file);
    add('s3a.cold_ms', cold.first);
    add('s3b.cold_ms', cold.second);
    add('s8.ttfr_ms', cold.first);

    await clearProfile(page);
    checkResponse(await page.goto('/'));
    const warm = await importLibrary(page, file);
    add('s3a.warm_ms', warm.first);
    add('s3b.warm_ms', warm.second);
    const pick = await firstPick(page);
    for (const duration of await measureMoods(page)) add('s4.vibe_ms', duration);
    const book = await visitBookAndMap(page, pick);
    add('s6.third_party_hosts', [...hosts].sort());
    return book;
  });

  await withPage(browser, baseURL, async ({ page, context, hosts }) => {
    // The setting link opens the library settings, also on a first visit.
    checkResponse(await page.goto('/#external-requests'));
    await page.locator('#external-requests').check();
    // Count only requests made with the setting on: start a fresh list and reload.
    hosts.clear();
    checkResponse(await page.reload());
    await importLibrary(page, file);
    await visitBookAndMap(page);
    add('s6.third_party_hosts_no_external', [...hosts].sort());
    add('s7.offline_ok', await offlineImport(context, page, file));
  });
  return id;
}

async function measureReference(browser, baseURL, steps, add) {
  // Use independent cold navigations so the idle observation adds no time to TTFR.
  const bytes = await withPage(browser, baseURL, session => firstLoad(session, true));
  add('s8.first_load_bytes', bytes['s8.first_load_bytes']);
  await withPage(browser, baseURL, async ({ page }) => {
    const start = performance.now();
    checkResponse(await page.goto('/', { waitUntil: 'commit' }));
    for (const step of steps) {
      if ('fill' in step) await page.locator(step.fill).fill(step.text);
      else if ('click' in step) await page.locator(step.click).click();
      else if ('press' in step) await page.keyboard.press(step.press);
      else await page.locator(step.waitFor).waitFor({ state: 'visible' });
    }
    add('s8.ttfr_ms', performance.now() - start);
  });
}

async function lighthouseScores(baseURL, id, runs, add) {
  const { default: lighthouse } = await import('lighthouse');
  const categories = ['performance', 'accessibility', 'best-practices', 'seo'];
  const directory = await mkdtemp(join(tmpdir(), 'pustak-lighthouse-'));
  let context;
  try {
    // Full Chromium in the new headless mode, as the Lighthouse CLI uses (not the headless shell).
    context = await chromium.launchPersistentContext(directory, {
      channel: 'chromium',
      args: ['--remote-debugging-port=0', '--no-sandbox'],
    });
    const portFile = await readFile(join(directory, 'DevToolsActivePort'), 'utf8');
    const port = Number(portFile.split(/\r?\n/)[0]);
    if (!Number.isInteger(port) || port <= 0) throw new Error('Missing Lighthouse debugging port.');
    for (let index = 0; index < runs; index++) {
      for (const path of ['/', '/book/', '/map/', '/how/']) {
        const url = new URL(path, baseURL);
        if (path === '/book/') url.searchParams.set('id', id);
        const result = await lighthouse(url.href, { port, onlyCategories: categories, logLevel: 'error' });
        if (!result || result.lhr.runtimeError) {
          throw new Error(result?.lhr.runtimeError?.message ?? `Lighthouse failed for ${path}`);
        }
        for (const category of categories) {
          const score = result.lhr.categories[category].score;
          if (!Number.isFinite(score)) throw new Error(`Missing Lighthouse ${category} score for ${path}`);
          add(`s2.${path}.${category}`, Math.round(100 * score));
        }
      }
    }
  } finally {
    try {
      await context?.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

function aggregate(key, values) {
  if (key.startsWith('s6.')) return [...new Set(values.flat())].sort();
  if (key === 's7.offline_ok') return values.every(value => value === true);
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return key.startsWith('s2.') ? Math.round(median) : median;
}

async function main() {
  const { values } = parseArgs({ options: {
    url: { type: 'string' }, runs: { type: 'string', default: '5' }, out: { type: 'string' },
    reference: { type: 'boolean', default: false }, lighthouse: { type: 'boolean' },
    flow: { type: 'string' }, pair: { type: 'string' },
  } });
  if (values.pair && !/^pair-[0-9]{1,8}$/.test(values.pair)) throw Error('Use an anonymous label such as --pair pair-1.');
  const baseURL = siteURL(values.url);
  const runs = Number(values.runs);
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('--runs must be a positive integer.');
  if (!values.out) throw new Error('Pass the JSON destination with --out.');
  if (values.reference && values.lighthouse) throw new Error('--lighthouse requires the Pustak site.');
  const flow = values.reference ? referenceFlow(values.flow) : undefined;
  const file = values.reference ? undefined : await makeImport(baseURL);
  const measuredAt = new Date().toISOString();
  const samples = {};
  const add = (key, value) => (samples[key] ??= []).push(value);
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  let book;
  try {
    for (let index = 0; index < runs; index++) {
      if (values.reference) await measureReference(browser, baseURL, flow, add);
      else book = await siteRun(browser, baseURL, file, add);
    }
  } finally {
    await browser.close();
  }
  if (values.lighthouse) await lighthouseScores(baseURL, book, runs, add);
  const metrics = Object.fromEntries(Object.entries(samples).map(([key, values]) =>
    [key, aggregate(key, values)]));
  const output = {
    script: 'site/tests/measure.mjs', url: baseURL, reference: values.reference,
    measured_at: measuredAt,
    pair: values.pair,
    profile, runs, metrics, samples,
  };
  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(values.out, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  console.table(Object.entries(metrics).map(([metric, value]) => ({
    metric, value: Array.isArray(value) ? JSON.stringify(value) : value,
  })));
}

if (import.meta.main) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
