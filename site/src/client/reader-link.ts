import type { ReaderManifest } from '../lib/types.ts';
import '../styles/reader-link.css';

export function appendReaderLink(
  caption: HTMLElement, reader: ReaderManifest | undefined, work: string | undefined, title: string,
) {
  if (!reader || !work || !Object.hasOwn(reader.books, work)) return;
  const link = document.createElement('a');
  link.className = 'card-read';
  link.dataset.action = 'read';
  link.dataset.astroPrefetch = 'false';
  link.href = `/read/#w=${encodeURIComponent(work)}`;
  link.setAttribute('aria-label', `Read online · ${title}`);
  link.textContent = 'Read online';
  caption.append(link);
}
