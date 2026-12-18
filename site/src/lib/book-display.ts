// Display rules for the book page. They change how text is shown, never the catalogue data.

/** Split prose into words for the summary overlap check. */
export function plainWords(text: string): string[] {
  return text.toLowerCase().normalize('NFD').replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1')
    .replace(/&/g, ' and ').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

/** Normalize familiar edition labels while retaining subtitles, numbers and other qualifiers. */
export function workKey(title: string): string {
  const text = title.trim().normalize('NFD')
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1')
    .normalize('NFC')
    .replace(/\p{Script=Latin}+/gu, word => word.toLowerCase())
    .replace(/&/g, ' and ')
    .replace(/\s+/g, ' ').trim();
  const base = text.replace(/\s*(?:\((?:adaptation|graphic novel)\)|\[(?:adaptation|graphic novel)\])$/, '').trim();
  return (base || text).replace(/^(?:the|a|an) (?=\S)/, '');
}

/** Keep catalogue order. A title match across work IDs requires a matching author credit. */
export function distinctWorks<T extends { id: number; work: string; title: string; authors?: string | null }>(
  current: T, books: T[], limit: number,
): T[] {
  function creditedTitle(book: T) {
    const author = book.authors?.trim().normalize('NFC');
    const title = workKey(book.title);
    return author && title ? JSON.stringify([author, title]) : undefined;
  }
  const works = new Set<string>();
  if (current.work) works.add(current.work);
  const ids = new Set([current.id]);
  const titles = new Set<string>();
  const own = creditedTitle(current);
  if (own) titles.add(own);
  const kept: T[] = [];
  for (const book of books) {
    if (kept.length >= limit) break;
    if (ids.has(book.id) || works.has(book.work)) continue;
    const title = creditedTitle(book);
    if (title && titles.has(title)) continue;
    if (title) titles.add(title);
    if (book.work) works.add(book.work);
    ids.add(book.id);
    kept.push(book);
  }
  return kept;
}

function pairs(text: string): Set<string> {
  const words = plainWords(text);
  const result = new Set<string>();
  for (let i = 1; i < words.length; i++) result.add(`${words[i - 1]} ${words[i]}`);
  return result;
}

/** Fraction of adjacent word pairs from the shorter set found in the larger set. */
export function sharedShare(a: string, b: string): number {
  const left = pairs(a);
  const right = pairs(b);
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  if (!small.size) return 0;
  let shared = 0;
  for (const pair of small) if (large.has(pair)) shared++;
  return shared / small.size;
}

/** True when two summaries repeat the same text or most of the same word pairs. */
export function repeats(a: string, b: string): boolean {
  const text = a.trim().normalize('NFC');
  return Boolean(text && text === b.trim().normalize('NFC')) || sharedShare(a, b) > 0.5;
}

export function subjectLabel(subject: string): string {
  const text = subject.replace(/\s+/g, ' ').trim();
  if (/\p{Lu}/u.test(text)) return text;
  return text.replace(/[\p{L}\p{M}\p{N}'’-]+/gu, word => {
    const letters = Array.from(word);
    return letters.length > 3 ? letters[0].toLocaleUpperCase('en') + letters.slice(1).join('') : word;
  });
}

/** Format a pick reason as a single line under the title. */
export function pickLine(reason: string): string {
  const letters = Array.from(reason.replace(/\s+/g, ' ').trim()).slice(0, 80);
  if (!letters.length) return '';
  if (/^\p{Lu}(?!\p{Lu})/u.test(letters.slice(0, 2).join(''))) letters[0] = letters[0].toLocaleLowerCase('en');
  const lead = letters.join('');
  return /^because\s/.test(lead) ? `In your picks ${lead}` : `In your picks: ${lead}`;
}
