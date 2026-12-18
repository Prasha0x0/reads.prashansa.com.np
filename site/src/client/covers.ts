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

function apply(img: HTMLImageElement) {
  const data = img.dataset;
  if (img.src.startsWith(origin) && !data.cover) data.coverUrl ??= img.src;
  const url = source(img);
  const local = fallback(img);
  if (blocked) img.removeAttribute('srcset');
  if (blocked || !url || data.coverFailed === url) {
    display(img, local);
    return;
  }
  const frame = img.closest<HTMLElement>('pustak-shelves .jacket');
  if (frame && !frame.style.backgroundImage) {
    frame.style.backgroundImage = `url("${local}")`;
    frame.style.backgroundSize = 'cover';
  }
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
  if (img.src.startsWith(origin) && img.naturalWidth === 1 && img.closest('pustak-shelves,starting-shelves')) {
    failed(img);
  } else img.dataset.loaded = '';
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
      if (img instanceof HTMLImageElement && img.isConnected && img.matches(selector)) apply(img);
      continue;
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
