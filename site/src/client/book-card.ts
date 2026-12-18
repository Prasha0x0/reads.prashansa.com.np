import { coverColour } from '../lib/cover.ts';
import type { CatalogueRow, ReaderManifest } from '../lib/types.ts';
import { appendReaderLink } from './reader-link.ts';

export function bookCard(row: CatalogueRow & {
  displayTitle?: string | null;
  titleEn?: string | null;
  englishTitle?: string | null;
}, reader?: ReaderManifest) {
  const title = row.displayTitle?.trim() || row.titleEn?.trim() || row.englishTitle?.trim()
    || row.title?.trim() || 'Untitled book';
  const author = row.authors?.trim() || 'Author unknown';
  const card = document.createElement('article');
  card.dataset.id = String(row.id);

  const image = document.createElement('img');
  image.alt = '';
  image.width = 160;
  image.height = 240;
  image.loading = 'lazy';
  image.decoding = 'async';
  // covers.ts sets the source after checking the reader's privacy setting.
  image.dataset.cover = String(row.coverId ?? '');
  image.dataset.title = title;
  image.dataset.author = author;

  const frame = document.createElement('span');
  frame.className = 'jacket';
  frame.dataset.title = title;
  frame.style.setProperty('--cover-ground', coverColour(title));
  frame.setAttribute('aria-hidden', 'true');
  frame.append(image);

  const caption = document.createElement('span');
  caption.className = 'pick-title';
  caption.textContent = title;
  const link = document.createElement('a');
  link.href = `/book/?w=${encodeURIComponent(row.work)}`;
  link.dataset.action = 'book';
  link.dir = 'auto';
  link.append(frame, caption);

  const heading = document.createElement('h3');
  heading.append(link);
  const byline = document.createElement('p');
  byline.className = 'pick-meta';
  byline.dir = 'auto';
  byline.textContent = row.year == null ? author : `${author} · ${row.year}`;
  appendReaderLink(byline, reader, row.work, title);
  const head = document.createElement('div');
  head.className = 'pick-head';
  head.append(heading, byline);
  card.append(head);
  return { card, link, title };
}
