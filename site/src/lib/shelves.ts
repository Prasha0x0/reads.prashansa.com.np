import type { ProfileBook, ReadingShelf } from './types.ts';

export const shelfNames = {
  to_read: 'Want to read',
  current: 'Currently reading',
  read: 'Read',
} satisfies Record<ReadingShelf, string>;

export const shelfKeys = Object.keys(shelfNames) as ReadingShelf[];

export function readingShelf(book?: ProfileBook): ReadingShelf | null {
  if (!book) return null;
  if (book.shelfEdit !== undefined) return book.shelfEdit;
  return book.shelf === 'dnf' ? null : book.shelf;
}

const exclusiveShelf: Record<ReadingShelf, string> = {
  to_read: 'to-read', current: 'currently-reading', read: 'read',
};

function isbn(value: unknown, length: 10 | 13) {
  if (typeof value !== 'string') return '';
  const digits = value.replace(/[-\s]/g, '').toUpperCase();
  if (length === 10 ? !/^\d{9}[\dX]$/.test(digits) : !/^97[89]\d{10}$/.test(digits)) return '';
  let sum = 0;
  for (let i = 0; i < length; i++) {
    const digit = digits[i] === 'X' ? 10 : Number(digits[i]);
    sum += digit * (length === 10 ? 10 - i : i % 2 ? 3 : 1);
  }
  return sum % (length === 10 ? 11 : 10) === 0 ? digits : '';
}

export function identifiers(book: ProfileBook) {
  return [isbn(book.isbn, 10), isbn(book.isbn13, 13) || isbn(book.isbn, 13)] as const;
}

function cell(value: string) {
  const safe = /^[\s\uFEFF]*[=+@-]/u.test(value) || /^[\t\r\n]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function goodreadsCSV(books: ProfileBook[]) {
  const lines = ['Title,Author,ISBN,ISBN13,My Rating,Exclusive Shelf'];
  for (const book of books) {
    const shelf = readingShelf(book);
    if (!shelf) continue;
    if (!book.title) throw new Error('Book titles are still unavailable.');
    lines.push([book.title, book.authors ?? '', ...identifiers(book),
      String(book.rating), exclusiveShelf[shelf]].map(cell).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
