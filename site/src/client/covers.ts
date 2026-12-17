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

function apply(img: HTMLImageElement) {
  const data = img.dataset;
  const id = Number(data.cover);
  if (img.src.startsWith(origin) && !Number.isSafeInteger(id)) data.coverUrl ??= img.src;
  if (img.src.startsWith(origin) && !data.cover && !data.coverUrl) data.coverUrl = img.src;
  const url = Number.isSafeInteger(id) && id > 0 ? coverUrl(id, data.coverSize === 'L' ? 'L' : 'M')
    : data.coverUrl?.startsWith(origin) ? data.coverUrl : '';
  if (blocked) img.removeAttribute('srcset');
  const next = !blocked && url && data.coverFailed !== url ? url : fallback(img);
  if (img.getAttribute('src') !== next) {
    delete data.loaded;
    img.referrerPolicy = 'no-referrer';
    img.src = next;
  } else if (img.complete && img.naturalWidth) data.loaded = '';
}

function scan(root: Document | Element) {
  if (root instanceof HTMLImageElement && root.matches(selector)) apply(root);
  root.querySelectorAll<HTMLImageElement>(selector).forEach(apply);
}

document.addEventListener('load', event => {
  const img = event.target;
  if (img instanceof HTMLImageElement && img.matches(selector) && img.naturalWidth) img.dataset.loaded = '';
}, true);
document.addEventListener('error', event => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !img.matches(selector) || !img.src.startsWith(origin)) return;
  img.dataset.coverFailed = img.src;
  delete img.dataset.loaded;
  img.src = fallback(img);
}, true);

function sync() {
  blocked = settingsUnavailable ? !allowedThisVisit : settings.noExternal;
  notice.hidden = !settingsUnavailable || !blocked;
  scan(document);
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
      if (img instanceof HTMLImageElement && img.matches(selector)) apply(img);
    } else for (const node of record.addedNodes) if (node instanceof Element) scan(node);
  }
}).observe(document.body, {
  childList: true, subtree: true, attributes: true,
  attributeFilter: ['src', 'srcset', 'data-cover', 'data-cover-size'],
});
void ready.then(() => { initialized = true; sync(); });
