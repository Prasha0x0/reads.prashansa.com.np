import { createManifestClient, IntegrityError, ManifestChanged } from '../lib/manifest.ts';
import { decodeBook, renderBlocks } from '../lib/reader-book.ts';
import type { ReaderBook } from '../lib/types.ts';

function field<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}

const root = field('edition-reader');
const heading = field('reader-heading');
const title = field('reader-title');
const status = field('reader-status');
const pages = field('reader-pages');
const back = field<HTMLAnchorElement>('reader-back');
const size = field<HTMLSelectElement>('reader-size');
const contents = field<HTMLDetailsElement>('reader-contents');
const list = field('reader-list');
const prev = field<HTMLButtonElement>('reader-prev');
const next = field<HTMLButtonElement>('reader-next');
const credits = field('reader-credits');
const manifestURL = '/models/manifest.json';
const cacheName = 'pustak-reader-editions-v1';

async function readerCache() {
  try { return await caches.open(cacheName); } catch { return undefined; }
}

async function match(url: string) {
  try { return await (await readerCache())?.match(url); } catch { return undefined; }
}

async function remember(url: string, body: BodyInit) {
  try {
    const cache = await readerCache();
    if (!cache) return false;
    await cache.put(url, new Response(body, { headers: { 'Content-Type': 'application/json' } }));
    return true;
  } catch {
    return false;
  }
}

const client = createManifestClient(async (input, init) => {
  const url = String(input);
  if (url === manifestURL) {
    try {
      const response = await fetch(input, init);
      if (response.status !== 503) return response;
      return await match(url) ?? response;
    } catch (error) {
      const cached = await match(url);
      if (cached) return cached;
      throw error;
    }
  }
  if (init?.cache !== 'reload') {
    const cached = await match(url);
    if (cached) return cached;
  }
  return fetch(input, { ...init, cache: 'no-store', redirect: 'error' });
});

let book: ReaderBook | undefined;
let chapter = 0;
let generation = 0;
let timer: number | undefined;
let storageKey = '';
let offlineNotice = '';

function save() {
  clearTimeout(timer);
  if (!book) return;
  try {
    localStorage.setItem(storageKey, JSON.stringify({
      chapter: book.chapters[chapter].id, y: window.scrollY, size: size.value,
    }));
  } catch { /* Reading is available without storage. */ }
}

function restore(edition: ReaderBook) {
  let index = 0;
  let y = 0;
  size.value = 'standard';
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (saved) {
      const found = edition.chapters.findIndex(c => c.id === saved.chapter);
      if (found >= 0) {
        index = found;
        if (Number.isFinite(saved.y) && saved.y >= 0) y = saved.y;
      }
      if (['large', 'largest'].includes(saved.size)) size.value = saved.size;
    }
  } catch { /* Ignore an incomplete saved position. */ }
  root.dataset.size = size.value;
  return { index, y };
}

function textElement(tag: 'h2' | 'h3' | 'p', text: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function link(label: string, url: string) {
  const node = document.createElement('a');
  node.href = url;
  node.textContent = label;
  node.referrerPolicy = 'no-referrer';
  node.dataset.astroPrefetch = 'false';
  return node;
}

function showCredits(edition: ReaderBook) {
  const { source, end } = edition;
  const sources = document.createElement('p');
  if (source.name === 'Standard Ebooks') {
    sources.append(link('Edition page', source.url), ' · ', link('Source repository commit',
      `https://github.com/standardebooks/${source.repo}/commit/${source.commit}`));
  } else {
    sources.append(link(`Project Gutenberg ebook ${source.ebook}`, source.url));
  }
  const editionLabel = source.name === 'Standard Ebooks'
    ? 'Standard Ebooks edition' : 'Text from Project Gutenberg';
  credits.replaceChildren(textElement('h2', 'Edition credits'), textElement('p', edition.title),
    textElement('p', edition.authors.join(', ')), textElement('p', editionLabel),
    sources, textElement('p', source.license), textElement('p', 'Converted to reader format by Pustak.'),
    textElement('h3', 'Colophon'), renderBlocks(end.colophon),
    textElement('h3', 'Uncopyright'), renderBlocks(end.uncopyright));
}

function showContents(edition: ReaderBook) {
  list.replaceChildren();
  let front: HTMLOListElement | undefined;
  edition.chapters.forEach((entry, index) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = entry.title;
    button.dataset.chapter = String(index);
    button.addEventListener('click', () => showChapter(index, true));
    item.append(button);
    if (edition.source.name === 'Standard Ebooks' && entry.id.startsWith('front-matter-')) {
      if (!front) {
        const group = document.createElement('li');
        front = document.createElement('ol');
        front.setAttribute('aria-label', 'Front matter');
        group.append('Front matter', front);
        list.append(group);
      }
      front.append(item);
    } else list.append(item);
  });
}

function showChapter(index: number, focus: boolean) {
  if (!book || index < 0 || index >= book.chapters.length) return;
  chapter = index;
  const current = book.chapters[index];
  const body = renderBlocks(current.blocks);
  const first = body.firstElementChild;
  if (first?.matches('h2,h3') && first.textContent?.trim() === current.title) {
    heading.replaceChildren(...Array.from(first.childNodes));
    first.remove();
  } else heading.textContent = current.title;
  field('reader-text').replaceChildren(body);
  prev.disabled = index === 0;
  next.disabled = index === book.chapters.length - 1;
  credits.hidden = !next.disabled;
  if (!credits.hidden) showCredits(book);
  else credits.replaceChildren();
  list.querySelector('[aria-current]')?.removeAttribute('aria-current');
  list.querySelector(`[data-chapter="${index}"]`)?.setAttribute('aria-current', 'true');
  contents.open = false;
  status.textContent = `Chapter ${index + 1} of ${book.chapters.length}.${offlineNotice}`;
  if (focus) {
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start', behavior: 'instant' });
    save();
  }
}

function workKey() {
  return new URLSearchParams(location.hash.slice(1)).get('w') ?? '';
}

async function openWork() {
  const active = ++generation;
  save();
  book = undefined;
  offlineNotice = '';
  const work = workKey();
  const valid = /^OL\d+W$/.test(work);
  pages.hidden = true;
  title.textContent = 'Reader';
  document.title = 'Reader | Pustak';
  back.href = valid ? `/book/?w=${encodeURIComponent(work)}` : '/book/';
  if (!valid) {
    status.textContent = 'Unknown work. Open the reader from a book’s details.';
    return;
  }
  status.textContent = 'Opening edition.';
  let loadingManifest = true;
  try {
    const manifest = await client.loadManifest({ force: true });
    if (active !== generation) return;
    const savedMap = await remember(manifestURL, JSON.stringify(manifest));
    if (active !== generation) return;
    loadingManifest = false;
    const record = manifest.reader?.books[work];
    if (!record) {
      status.textContent = manifest.reader ? 'No reader edition was found for this work.' :
        'This catalogue release has no reader editions.';
      return;
    }
    const bytes = await client.fetchVerified(record, manifest);
    if (active !== generation) return;
    let edition: ReaderBook;
    try { edition = decodeBook(bytes, work); }
    catch { throw new IntegrityError('Invalid edition content'); }
    const savedBook = await remember(`/models/${record.path}`, bytes);
    if (active !== generation) return;
    if (!savedMap || !savedBook) offlineNotice = ' Offline storage is unavailable.';
    storageKey = `pustak-reader:${work}:${record.sha256}`;
    const position = restore(edition);
    book = edition;
    root.lang = edition.language;
    document.title = `${edition.title} | Pustak`;
    title.textContent = edition.title;
    showContents(edition);
    field('reader-source').replaceChildren(link(`Text from ${edition.source.name}`, edition.source.url));
    pages.hidden = false;
    showChapter(position.index, false);
    window.scrollTo({ top: position.y, behavior: 'instant' });
  } catch (error) {
    if (active !== generation) return;
    book = undefined;
    pages.hidden = true;
    if (error instanceof ManifestChanged) status.textContent = 'This release changed. Reload to open the current edition.';
    else if (loadingManifest) status.textContent = 'The edition list could not load. Reconnect and try again.';
    else if (!navigator.onLine) status.textContent = 'This edition is unavailable offline. Open it while connected.';
    else if (error instanceof IntegrityError) status.textContent = 'The edition is missing or could not be verified. Reload to try again.';
    else status.textContent = 'The edition download failed. Check your connection and try again.';
  }
}

prev.addEventListener('click', () => showChapter(chapter - 1, true));
next.addEventListener('click', () => showChapter(chapter + 1, true));
size.addEventListener('change', () => {
  root.dataset.size = size.value;
  save();
});
window.addEventListener('scroll', () => {
  clearTimeout(timer);
  timer = window.setTimeout(save, 150);
}, { passive: true });
window.addEventListener('pagehide', save);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') save();
});
window.addEventListener('hashchange', () => void openWork());
document.querySelector<HTMLAnchorElement>('a.skip[href="#main"]')?.addEventListener('click', event => {
  event.preventDefault();
  field('main').focus();
});
history.scrollRestoration = 'manual';
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
}
void openWork();
