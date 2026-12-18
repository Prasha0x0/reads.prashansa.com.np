import { coverUrl, typographicCover } from '../lib/cover.ts';
import { settingsUnavailable } from '../lib/profile.ts';
import { ready, settings } from './store.ts';

const origin = 'https://covers.openlibrary.org/';
const selector = `img[data-cover],img[data-cover-url],img[src^="${origin}"]`;
const notice = document.querySelector<HTMLElement>('[data-cover-notice]')!;
let initialized = false;
let blocked = true;
let allowedThisVisit = false;

const requested = new WeakMap<HTMLImageElement, string>();
const waiting = new Map<HTMLImageElement, string>();
const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(entries => {
  for (const entry of entries) {
    const img = entry.target as HTMLImageElement;
    const url = waiting.get(img);
    if (!entry.isIntersecting || !img.isConnected || !url || url !== source(img)) continue;
    requested.set(img, url);
    apply(img);
  }
}, { rootMargin: '400px' });

function stopWaiting(img: HTMLImageElement) {
  if (waiting.delete(img)) observer?.unobserve(img);
  delete img.dataset.coverPending;
}

function fallback(img: HTMLImageElement) {
  const data = img.dataset;
  const card = img.closest('article');
  data.coverFallback ??= img.src.startsWith('data:') ? img.src : typographicCover(
    data.title || card?.querySelector('h3')?.textContent?.trim() || img.alt || 'Untitled book',
    data.author || card?.querySelector('.pick-meta')?.textContent || '',
  );
  return data.coverFallback;
}

function source(img: HTMLImageElement) {
  if (img.hasAttribute('data-cover')) {
    const id = Number(img.dataset.cover);
    return Number.isSafeInteger(id) && id > 0 ? coverUrl(id, img.dataset.coverSize === 'L' ? 'L' : 'M') : '';
  }
  return img.dataset.coverUrl?.startsWith(origin) ? img.dataset.coverUrl : '';
}

function display(img: HTMLImageElement, url: string) {
  if (img.getAttribute('src') !== url) {
    delete img.dataset.loaded;
    img.referrerPolicy = 'no-referrer';
    img.src = url;
  } else if (img.complete && img.naturalWidth) img.dataset.loaded = '';
}

function apply(img: HTMLImageElement) {
  const data = img.dataset;
  if (img.src.startsWith(origin) && !img.hasAttribute('data-cover')) data.coverUrl ??= img.src;
  const url = source(img);
  const local = fallback(img);
  if (blocked) img.removeAttribute('srcset');
  if (blocked || !url || data.coverFailed === url) {
    stopWaiting(img);
    display(img, local);
    return;
  }
  const frame = img.closest<HTMLElement>('pustak-shelves .jacket');
  if (frame && !frame.style.backgroundImage) {
    frame.style.backgroundImage = `url("${local}")`;
    frame.style.backgroundSize = 'cover';
  }
  if (observer && img.hasAttribute('data-cover') && img.loading !== 'eager' &&
      requested.get(img) !== url && img.src !== url) {
    if (waiting.get(img) !== url) {
      observer.unobserve(img);
      waiting.set(img, url);
      img.dataset.coverPending = '';
      observer.observe(img);
    }
    display(img, local);
    return;
  }
  stopWaiting(img);
  display(img, url);
}

function eachImage(root: Document | Element, visit: (img: HTMLImageElement) => void) {
  if (root instanceof HTMLImageElement && root.matches(selector)) visit(root);
  root.querySelectorAll<HTMLImageElement>(selector).forEach(visit);
}

function failed(img: HTMLImageElement) {
  img.dataset.coverFailed = img.src;
  display(img, fallback(img));
}

document.addEventListener('load', event => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !img.matches(selector) || !img.naturalWidth) return;
  if (img.complete && img.src.startsWith(origin) && img.naturalWidth === 1) failed(img);
  else img.dataset.loaded = '';
}, true);
document.addEventListener('error', event => {
  const img = event.target;
  if (img instanceof HTMLImageElement && img.matches(selector) && img.src.startsWith(origin)) failed(img);
}, true);

function sync() {
  blocked = settingsUnavailable ? !allowedThisVisit : settings.noExternal;
  notice.hidden = !settingsUnavailable || !blocked;
  eachImage(document, apply);
}

notice.querySelector('button')!.onclick = () => {
  allowedThisVisit = true;
  sync();
};
document.addEventListener('pustak:settings-changed', () => {
  allowedThisVisit = false;
  if (initialized) sync();
});
new MutationObserver(records => {
  for (const record of records) {
    if (record.type === 'attributes') {
      const img = record.target;
      if (!(img instanceof HTMLImageElement) || !img.isConnected) continue;
      if (record.attributeName === 'data-cover' && !img.hasAttribute('data-cover')) {
        stopWaiting(img);
        delete img.dataset.coverUrl;
        display(img, fallback(img));
      } else if (img.matches(selector)) apply(img);
      continue;
    }
    for (const node of record.removedNodes) {
      if (node instanceof Element && !node.isConnected) eachImage(node, stopWaiting);
    }
    for (const node of record.addedNodes) {
      if (node instanceof Element && node.isConnected) eachImage(node, apply);
    }
  }
}).observe(document.body, {
  childList: true, subtree: true, attributes: true,
  attributeFilter: ['src', 'srcset', 'data-cover', 'data-cover-size', 'data-cover-url'],
});
void ready.then(() => { initialized = true; sync(); });
