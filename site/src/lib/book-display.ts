// Display rules for the book page. They change how text is shown, never the catalogue data.

const articles = new Set(['the', 'a', 'an']);

/** Lower-case words with Latin accents and punctuation removed. Other scripts keep their marks. */
export function plainWords(text: string): string[] {
  return text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

/** A key that is the same for editions and adaptations of one work title. */
export function workKey(title: string): string {
  const words = plainWords(title.replace(/\([^()]*\)|\[[^[\]]*\]/g, ' '));
  const kept = words.filter(word => !articles.has(word));
  return (kept.length ? kept : words).join(' ') || title.trim().toLowerCase();
}

/**
 * Keep the first book for each work title, skip the current book and its other editions,
 * and stop at `limit` books.
 */
export function distinctWorks<T extends { id: number; work: string; title: string }>(
  current: T, books: T[], limit: number,
): T[] {
  const seen = new Set([workKey(current.title)]);
  const kept: T[] = [];
  for (const book of books) {
    if (kept.length === limit) break;
    if (book.id === current.id || book.work === current.work) continue;
    const key = workKey(book.title);
    if (seen.has(key)) continue;
    seen.add(key);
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

/**
 * The part of the shorter text that also occurs in the other text, from 0 to 1.
 * The measure uses pairs of adjacent words. Single words are not sufficient, because
 * two different summaries of one book share names and topic words.
 */
export function sharedShare(a: string, b: string): number {
  const left = pairs(a);
  const right = pairs(b);
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  if (!small.size) return 0;
  let shared = 0;
  for (const pair of small) if (large.has(pair)) shared++;
  return shared / small.size;
}

/** True when two summaries repeat the same sentences. */
export function repeats(a: string, b: string): boolean {
  return sharedShare(a, b) > 0.5;
}

/**
 * Title case for subjects that are all lower case: each word longer than three letters
 * starts with a capital. A subject that has capitals already stays as it is.
 */
export function subjectLabel(subject: string): string {
  const text = subject.replace(/\s+/g, ' ').trim();
  if (/\p{Lu}/u.test(text)) return text;
  return text.replace(/[\p{L}\p{M}\p{N}'’-]+/gu, word => {
    const letters = Array.from(word);
    return letters.length > 3 ? letters[0].toLocaleUpperCase('en') + letters.slice(1).join('') : word;
  });
}

/**
 * Turn the reason from Picks into one plain line. For example, "Similar to Middlemarch"
 * becomes "In your picks: similar to Middlemarch", and "Because you rated Emma 5 stars"
 * becomes "In your picks because you rated Emma 5 stars".
 */
export function pickLine(reason: string): string {
  const letters = Array.from(reason.replace(/\s+/g, ' ').trim()).slice(0, 80);
  if (!letters.length) return '';
  // Lower the first letter of a sentence, but not of a name in capitals such as "BBC".
  if (/^\p{Lu}(?!\p{Lu})/u.test(letters.slice(0, 2).join(''))) letters[0] = letters[0].toLocaleLowerCase('en');
  const lead = letters.join('');
  // "Because you rated …" reads as one clause after "In your picks".
  return /^because\s/.test(lead) ? `In your picks ${lead}` : `In your picks: ${lead}`;
}
