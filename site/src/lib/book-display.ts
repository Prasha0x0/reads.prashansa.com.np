type BookTitles = {
  title?: string | null;
  displayTitle?: string | null;
  titleEn?: string | null;
  englishTitle?: string | null;
};

export function cardTitle(book: BookTitles): string {
  return book.displayTitle?.trim() || book.titleEn?.trim() || book.englishTitle?.trim()
    || book.title?.trim() || 'Untitled book';
}

export function formatYear(year: number | null | undefined): string {
  if (year == null) return '';
  if (year < 0) return `c. ${-year} BC`;
  if (year < 1000) return `c. ${year}`;
  return String(year);
}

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

type Work = { id: number; work: string; title: string; authors?: string | null };
type Shelves<T> = { cf: T[]; text: T[] };

function workIdentifiers(book: Work): string[] {
  const keys = [`id:${book.id}`];
  if (book.work) keys.push(`work:${book.work}`);
  const author = book.authors?.trim().normalize('NFC');
  const title = workKey(book.title);
  if (author && title) keys.push(JSON.stringify([author, title]));
  return keys;
}

/** Compare original rank positions. At each position the readership shelf chooses first. */
export function neighbourShelves<T extends Work>(
  current: T, ranked: Shelves<T>, limit: number,
): Shelves<T> {
  const seen = new Set(workIdentifiers(current));
  const shelves: Shelves<T> = { cf: [], text: [] };
  const depth = Math.max(ranked.cf.length, ranked.text.length);
  for (let rank = 0; rank < depth; rank++) {
    if (shelves.cf.length >= limit && shelves.text.length >= limit) break;
    for (const kind of ['cf', 'text'] as const) {
      const book = ranked[kind][rank];
      if (!book || shelves[kind].length >= limit) continue;
      const keys = workIdentifiers(book);
      if (keys.some(key => seen.has(key))) continue;
      shelves[kind].push(book);
      for (const key of keys) seen.add(key);
    }
  }
  return shelves;
}

/** Keep each group's recommendation order when placing discoveries first. */
export function previewOrder<T extends { id: number }>(books: T[], library: { has(id: number): boolean }): T[] {
  const discoveries: T[] = [];
  const familiar: T[] = [];
  for (const book of books) (library.has(book.id) ? familiar : discoveries).push(book);
  return discoveries.concat(familiar);
}

/** Keep catalogue order. A title match across work IDs requires a matching author credit. */
export function distinctWorks<T extends Work>(current: T, books: T[], limit: number): T[] {
  return neighbourShelves(current, { cf: books, text: [] }, limit).cf;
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

const properNames = new Set((
  'irish english british american french german russian spanish indian nepali nepalese italian ' +
  'portuguese japanese chinese korean arabic greek latin scottish welsh dutch canadian australian ' +
  'irishland ireland england britain america france germany russia spain india nepal italy verona'
).split(' '));

const foreignWords = /(?:^|[^\p{L}\p{M}])(?:entre|de la|del|und|des|et|y|los|las|dos|das|degli|della)(?![\p{L}\p{M}])/iu;
const generic = /^(fiction|literature|books|general|non[- ]?fiction)$/i;
const genre = /\b(fiction|romance|fantasy|mystery|thriller|poetry|drama|biography|autobiography|memoir|horror|satire|comedy|folklore|essays|short stories|nonfiction)\b/i;
const translations = new Map([
  ['philosophie', 'Philosophy'],
  ['ficción', 'Fiction'],
  ['roman', 'Novel'],
]);

export function subjectLabel(subject: string): string {
  let text = subject.normalize('NFC').replace(/\s+/g, ' ').trim()
    .replace(/[\s,.;:!?،؛。，、！？：；…]+$/u, '');
  const translated = translations.get(text.toLowerCase());
  if (translated) return translated;
  // Strip trailing catalogue subdivisions and balanced parenthetical qualifiers.
  while (text) {
    const base = text.replace(/\s*(?:,|--)\s*fiction$/i, '').trimEnd();
    if (base !== text) {
      if (/^girls$/i.test(base)) return 'Girls in fiction';
      text = base;
      continue;
    }
    if (!text.endsWith(')')) break;
    let depth = 1;
    let start = text.length - 1;
    while (start > 0 && depth) {
      const char = text[--start];
      if (char === ')') depth++;
      if (char === '(') depth--;
    }
    if (depth) break;
    text = text.slice(0, start).trimEnd();
  }
  if (/^holocaust,\s*jewish$/i.test(text)) return 'Holocaust';
  if (/^(?:conflict of generations|generational conflict)$/i.test(text)) return 'Generational conflict';
  text = text.replace(/\p{L}+/gu, word => properNames.has(word)
    ? word[0].toUpperCase() + word.slice(1) : word);
  if (/\p{Lu}/u.test(text)) return text.replace(/^\p{Ll}/u, letter => letter.toUpperCase());
  return text.replace(/[\p{L}\p{M}\p{N}'’-]+/gu, word => {
    const letters = Array.from(word);
    return letters.length > 3 ? letters[0].toLocaleUpperCase('en') + letters.slice(1).join('') : word;
  });
}

/** Choose up to three labels, preferring a specific genre for the first chip. */
export function displaySubjects(subjects: string[]): { tag?: string; others: string[] } {
  const unique = new Map<string, string>();
  for (const subject of subjects) {
    const label = subjectLabel(subject);
    const key = label.toLowerCase();
    if (key && !unique.has(key)) unique.set(key, label);
  }
  const labels = [...unique.values()];
  const english = labels.filter(label => !foreignWords.test(label));
  const pool = english.length ? english : labels;
  const genres = pool.filter(label => genre.test(label));
  const tag = genres.find(label => !generic.test(label)) ?? genres[0];
  return { tag, others: pool.filter(label => label !== tag).slice(0, tag ? 2 : 3) };
}

/** Keep the complete title and rating from the fragment. */
export function pickLine(reason: string): string {
  return reason.replace(/\s+/g, ' ').trim()
    .replace(/^because\s+(?=you rated\b)/i, '')
    .replace(/^\p{Ll}/u, letter => letter.toUpperCase());
}
