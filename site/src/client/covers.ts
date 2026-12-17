import { coverUrl, typographicCover } from '../lib/cover.ts';
import { settingsUnavailable } from '../lib/profile.ts';
import { ready, settings } from './store.ts';

const selector = 'img[data-cover],img[src^="https://covers.openlibrary.org/"]';
const notice = document.querySelector<HTMLElement>('[data-cover-notice]')!;
let blocked = true;
let allowedThisVisit = false;

function apply(img: HTMLImageElement) {
  const data = img.dataset;
  const external = img.src.startsWith('https://covers.openlibrary.org/');
  if (external) {
    data.cover ??= '';
    data.coverUrl = img.src;
  }
  if (blocked) {
    const card = img.closest('article');
    data.coverFallback ??= img.src.startsWith('data:') ? img.src : typographicCover(
      data.title || card?.querySelector('h3')?.textContent?.trim() || img.alt || 'Untitled book',
      data.author || card?.querySelector('.pick-meta')?.textContent || '',
    );
    img.removeAttribute('srcset');
    if (img.getAttribute('src') !== data.coverFallback) img.src = data.coverFallback;
  } else if (!external && (img.getAttribute('src') === data.coverFallback || !img.hasAttribute('src'))) {
    const url = data.coverUrl || (Number(data.cover) > 0 ? coverUrl(Number(data.cover), 'M') : '');
    if (url.startsWith('https://covers.openlibrary.org/') && !data.coverFailed) {
      img.addEventListener('error', () => {
        data.coverFailed = '1';
        img.src = data.coverFallback ?? typographicCover(data.title || img.alt, data.author || '');
      }, { once: true });
      img.referrerPolicy = 'no-referrer';
      img.src = url;
    }
  }
}

function scan(node: Element | Document) {
  if (node instanceof HTMLImageElement && node.matches(selector)) apply(node);
  node.querySelectorAll<HTMLImageElement>(selector).forEach(apply);
}

function sync() {
  blocked = settings.noExternal && !(settingsUnavailable && allowedThisVisit);
  notice.hidden = !settingsUnavailable || !blocked;
  scan(document);
}

notice.querySelector('button')!.onclick = () => {
  allowedThisVisit = true;
  sync();
};
document.addEventListener('pustak:settings-changed', () => {
  allowedThisVisit = false;
  sync();
});
new MutationObserver(records => {
  for (const record of records) {
    if (record.type === 'attributes') {
      const img = record.target;
      if (img instanceof HTMLImageElement && img.matches(selector)) apply(img);
    } else for (const node of record.addedNodes) if (node instanceof Element) scan(node);
  }
}).observe(document.body, { childList: true, subtree: true, attributes: true,
  attributeFilter: ['src', 'srcset', 'data-cover'] });
void ready.then(sync);
