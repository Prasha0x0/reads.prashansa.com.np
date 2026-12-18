import { coverUrl, typographicCover } from '../lib/cover.ts';
import { settingsUnavailable } from '../lib/profile.ts';
import { ready, settings } from './store.ts';

const origin = 'https://covers.openlibrary.org/';
const selector = `img[data-cover],img[src^="${origin}"]`;
const notice = document.querySelector<HTMLElement>('[data-cover-notice]')!;
let initialized = false;
let blocked = true;
let allowedThisVisit = false;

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
  const id = Number(img.dataset.cover);
  if (Number.isSafeInteger(id) && id > 0) return coverUrl(id, img.dataset.coverSize === 'L' ? 'L' : 'M');
  return img.dataset.coverUrl?.startsWith(origin) ? img.dataset.coverUrl : '';
}

function display(img: HTMLImageElement, url: string) {
  if (img.getAttribute('src') !== url) {
    delete img.dataset.loaded;
    img.referrerPolicy = 'no-referrer';
    img.src = url;
  } else if (img.complete && img.naturalWidth) img.dataset.loaded = '';
}

const pending = new WeakMap<HTMLImageElement, HTMLImageElement>();
const visible = new WeakSet<HTMLImageElement>();
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const img = entry.target as HTMLImageElement;
    if (entry.isIntersecting) {
      visible.add(img);
      if (img.isConnected) apply(img);
    } else visible.delete(img);
  }
}, { rootMargin: '200px' });

function cancel(img: HTMLImageElement) {
  const request = pending.get(img);
  if (!request) return;
  pending.delete(img);
  request.onload = request.onerror = null;
  request.removeAttribute('src');
}

function apply(img: HTMLImageElement) {
  const data = img.dataset;
  if (img.src.startsWith(origin) && !data.cover) data.coverUrl ??= img.src;
  const url = source(img);
  const local = fallback(img);
  if (blocked) img.removeAttribute('srcset');
  if (blocked || !url || data.coverFailed === url) {
    cancel(img);
    observer.unobserve(img);
    visible.delete(img);
    display(img, local);
    return;
  }
  if (!img.closest('pustak-shelves,starting-shelves')) {
    display(img, url);
    return;
  }
  if (img.getAttribute('src') === url) return;
  display(img, local);
  if (pending.get(img)?.src === url) return;
  cancel(img);
  observer.observe(img);
  if (!visible.has(img)) return;

  const request = new Image();
  pending.set(img, request);
  request.referrerPolicy = 'no-referrer';
  request.fetchPriority = 'low';
  const finish = (ok: boolean) => {
    if (pending.get(img) !== request) return;
    pending.delete(img);
    observer.unobserve(img);
    visible.delete(img);
    if (blocked || !img.isConnected || source(img) !== url) return;
    if (ok && request.naturalWidth > 1) display(img, url);
    else data.coverFailed = url;
  };
  request.onload = () => finish(true);
  request.onerror = () => finish(false);
  request.src = url;
}

function eachImage(root: Document | Element, visit: (img: HTMLImageElement) => void) {
  if (root instanceof HTMLImageElement && root.matches(selector)) visit(root);
  root.querySelectorAll<HTMLImageElement>(selector).forEach(visit);
}

document.addEventListener('load', event => {
  const img = event.target;
  if (img instanceof HTMLImageElement && img.matches(selector) && img.naturalWidth) img.dataset.loaded = '';
}, true);
document.addEventListener('error', event => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !img.matches(selector) || !img.src.startsWith(origin)) return;
  img.dataset.coverFailed = img.src;
  display(img, fallback(img));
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
      if (img instanceof HTMLImageElement && img.isConnected && img.matches(selector)) apply(img);
      continue;
    }
    for (const node of record.removedNodes) {
      if (node instanceof Element && !node.isConnected) eachImage(node, img => {
        cancel(img);
        observer.unobserve(img);
        visible.delete(img);
      });
    }
    for (const node of record.addedNodes) {
      if (node instanceof Element && node.isConnected) eachImage(node, apply);
    }
  }
}).observe(document.body, {
  childList: true, subtree: true, attributes: true,
  attributeFilter: ['src', 'srcset', 'data-cover', 'data-cover-size'],
});
void ready.then(() => { initialized = true; sync(); });
