import { cleanIsbn } from "./isbn.ts";
import { normAuthor, normTitle } from "./text.ts";

export type Format = "goodreads" | "storygraph" | "librarything" | "openlibrary";

export function headerName(name: string): string {
  return name.trim().toLowerCase().replace(/[_\s]+/g, " ");
}

export function detectFormat(header: string[]): Format | null {
  const fields = new Set(header.map(headerName));
  // Reading log exports are assumed to identify works and shelves by these names.
  if (fields.has("work id") && (fields.has("bookshelf") || fields.has("shelf"))) {
    return "openlibrary";
  }
  if (!fields.has("title")) return null;
  if (fields.has("read status") && (fields.has("isbn/uid") || fields.has("authors"))) {
    return "storygraph";
  }
  if (fields.has("primary author") && (fields.has("collections") || fields.has("isbns"))) {
    return "librarything";
  }
  if (fields.has("book id") || (fields.has("author") && fields.has("my rating"))) {
    return "goodreads";
  }
  return null;
}

type Lookup<K> = (key: K) => number | Promise<number>; // A miss returns -1.

export interface ImportMaps {
  isbn: Lookup<bigint>;
  gr: Lookup<bigint>;
  title: Lookup<string>;
  work: Lookup<string>;
}

export interface BookIdentity {
  title: string;
  author: string;
  isbns: string[];
  goodreadsId?: string;
  workId?: string;
}

export interface Match {
  id: number;
  how: "isbn" | "goodreads" | "title" | "work";
}

export async function matchRow(row: BookIdentity, maps: ImportMaps): Promise<Match | null> {
  if (row.workId) {
    const work = /^(?:\/works\/)?(OL[0-9]+W)$/.exec(row.workId.trim());
    if (!work) return null;
    const id = await maps.work(work[1]);
    return id >= 0 ? { id, how: "work" } : null;
  }

  const tried = new Set<string>();
  for (const raw of row.isbns) {
    const isbn = cleanIsbn(raw);
    if (!isbn || tried.has(isbn)) continue;
    tried.add(isbn);
    const id = await maps.isbn(BigInt(isbn));
    if (id >= 0) return { id, how: "isbn" };
  }

  if (row.goodreadsId && /^\d{1,20}$/.test(row.goodreadsId)) {
    const id = await maps.gr(BigInt(row.goodreadsId));
    if (id >= 0) return { id, how: "goodreads" };
  }

  const title = normTitle(row.title);
  const author = normAuthor(row.author);
  if (!title || !author) return null;
  const id = await maps.title(`${title}|${author}`);
  return id >= 0 ? { id, how: "title" } : null;
}
