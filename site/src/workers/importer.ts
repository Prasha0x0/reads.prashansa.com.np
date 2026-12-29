import Papa from "papaparse";
import { detectFormat, headerName, matchRow } from "../lib/match.ts";
import type { BookIdentity, Format, ImportMaps, Match } from "../lib/match.ts";
import type { Shelf } from "../lib/types.ts";

interface Reading {
  rating: number;
  shelf: Shelf;
  date?: string;
}

interface ImportRow extends BookIdentity, Reading {}

interface ImportResult {
  type: "result";
  matched: (Match & Reading)[];
  unmatched: { title: string; author: string; reason: string }[];
  format: Format;
  droppedPrivateFields: true;
  dropped_private_fields: true;
}

type Column = (name: string) => string;

const shelfNames = new Map<string, Shelf>([
  ["read", "read"], ["already read", "read"], ["finished", "read"],
  ["to read", "to_read"], ["want to read", "to_read"], ["wishlist", "to_read"],
  ["currently reading", "current"], ["reading", "current"],
  ["did not finish", "dnf"], ["dnf", "dnf"], ["abandoned", "dnf"],
]);

function readShelf(value: string): Shelf {
  for (const part of value.toLowerCase().split(/[,;|]/)) {
    const name = part.trim().replace(/[-_]+/g, " ");
    const shelf = shelfNames.get(name);
    if (shelf) return shelf;
  }
  return "read";
}

function readRating(value: string): number {
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) return 0;
  const rating = Number(value);
  return rating > 0 && rating <= 5 ? Math.max(1, Math.round(rating)) : 0;
}

function readDate(value: string): string | undefined {
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(value);
  if (!match) return undefined;
  const date = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  const time = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date
    ? date : undefined;
}

function project(format: Format, get: Column): ImportRow {
  const title = get("title");
  let author: string;
  let isbns: string[] = [];
  let goodreadsId: string | undefined;
  let workId: string | undefined;
  let status: string;
  let stars: string;
  let date: string | undefined;
  switch (format) {
    case "goodreads":
      author = get("author") || get("author l-f");
      isbns = [get("isbn13"), get("isbn")];
      goodreadsId = get("book id");
      status = get("exclusive shelf") || get("bookshelves") || get("shelves");
      stars = get("my rating");
      date = readDate(get("date read")) ?? readDate(get("date added"));
      break;
    case "storygraph":
      author = get("authors").split(/[,;]/, 1)[0].trim();
      isbns = [get("isbn/uid")];
      status = get("read status");
      stars = get("star rating");
      date = readDate(get("last date read")) ?? readDate(get("dates read"));
      break;
    case "librarything":
      author = get("primary author");
      isbns = get("isbns").replace(/^\[|\]$/g, "").split(/[,;|]/);
      status = get("collections");
      stars = get("rating");
      date = readDate(get("date read"));
      break;
    case "openlibrary":
      author = (get("authors") || get("author")).split(/[,;]/, 1)[0].trim();
      workId = get("work id");
      status = get("bookshelf") || get("shelf");
      stars = get("rating");
      date = readDate(get("date read")) ?? readDate(get("date added"));
      break;
  }
  return { title, author, isbns, goodreadsId, workId, rating: readRating(stars),
    shelf: readShelf(status), date };
}

function parseExport(input: string): { rows: ImportRow[]; format: Format } {
  const text = input.replace(/^\uFEFF/, "");
  if (!text.trim()) throw new Error("This file is empty. Choose an export containing at least one book.");
  const newline = text.search(/[\r\n]/);
  const firstLine = text.slice(0, newline < 0 ? text.length : newline);
  const rows: ImportRow[] = [];
  let format: Format | null = null;
  const columns = new Map<string, number>();
  Papa.parse<string[]>(text, {
    delimiter: firstLine.includes("\t") ? "\t" : ",",
    skipEmptyLines: "greedy",
    step({ data, errors }) {
      if (errors.length) throw new Error("Check the quotation marks in the export.");
      if (format === null) {
        format = detectFormat(data);
        if (format === null) throw new Error("Unsupported columns. Choose an original Goodreads, StoryGraph, LibraryThing or Open Library export with its header row.");
        data.forEach((field, i) => columns.set(headerName(field), i));
        return;
      }
      // Copy the projected strings so substrings cannot retain the source CSV.
      rows.push(structuredClone(project(format, name => (data[columns.get(name) ?? -1] ?? "").trim())));
    },
  });
  if (!format) throw new Error("This file is empty. Choose an export with a header and at least one book.");
  if (!rows.length) throw new Error("This export contains only a header. Add at least one book and export it again.");
  return { rows, format };
}

type Progress = (done: number, total: number) => void;
type Maps = ImportMaps | (() => Promise<ImportMaps>);

async function matchExport(
  { format, rows }: ReturnType<typeof parseExport>, source: Maps, progress?: Progress,
): Promise<ImportResult> {
  const result: ImportResult = { type: "result", format, matched: [], unmatched: [],
    droppedPrivateFields: true, dropped_private_fields: true };
  progress?.(0, rows.length);
  const maps = typeof source === "function" ? await source() : source;
  for (const [index, row] of rows.entries()) {
    const match = await matchRow(row, maps);
    if (match) {
      const { rating, shelf, date } = row;
      result.matched.push({ ...match, rating, shelf, date });
    } else {
      result.unmatched.push({ title: row.title, author: row.author,
        reason: row.workId ? "Unknown work ID" : "No catalogue match" });
    }
    const done = index + 1;
    if (done % 250 === 0 || done === rows.length) progress?.(done, rows.length);
  }
  return result;
}

export async function importLibrary(text: string, maps: Maps, progress?: Progress): Promise<ImportResult> {
  const projected = parseExport(text);
  text = "";
  return matchExport(projected, maps, progress);
}

async function catalogueMaps(): Promise<ImportMaps> {
  const { loadManifest, fetchVerified } = await import("../lib/manifest.ts");
  const { lookupIdMap } = await import("../lib/artifacts.ts");
  const manifest = await loadManifest();
  const files = manifest.catalogue.files;
  type Record = (typeof files)[number];
  const group = (file: Record) => file.path.split("/").pop()?.split(".")[0];
  const buffers = new Map<string, Promise<ArrayBuffer>>();
  function buffer(file: Record) {
    let pending = buffers.get(file.path);
    if (!pending) {
      pending = fetchVerified(file);
      buffers.set(file.path, pending);
    }
    return pending;
  }

  const ranges = files.filter(file => group(file) === "isbn" || group(file) === "gr")
    .map(file => ({ file, kind: group(file), bucket: Number(file.bucket),
      first: BigInt(file.first!), last: BigInt(file.last!) }));
  async function numeric(kind: "isbn" | "gr", key: bigint) {
    const bucket = kind === "gr" ? Number(key % 64n) : Number(String(key).slice(3, 5));
    const range = ranges.find(r => r.kind === kind && r.bucket === bucket &&
      r.first <= key && key <= r.last);
    return range ? lookupIdMap(await buffer(range.file), key) : -1;
  }
  async function loadTitles(): Promise<Map<string, number>> {
    const file = files.find(f => group(f) === "titlekey");
    if (!file) throw new Error("The catalogue has no title index.");
    const json = new TextDecoder().decode(await fetchVerified(file));
    return new Map(Object.entries<number>(JSON.parse(json)));
  }
  async function loadWorks(): Promise<Map<string, number>> {
    const index = new Map<string, number>();
    for (const file of files.filter(f => group(f) === "catalogue")) {
      const json = new TextDecoder().decode(await fetchVerified(file));
      for (const [id, work] of JSON.parse(json)) index.set(work, id);
    }
    return index;
  }
  let titles: Promise<Map<string, number>> | undefined;
  let works: Promise<Map<string, number>> | undefined;
  return {
    isbn: key => numeric("isbn", key),
    gr: key => numeric("gr", key),
    title: async key => (await (titles ??= loadTitles())).get(key) ?? -1,
    work: async key => (await (works ??= loadWorks())).get(key) ?? -1,
  };
}

interface ImportRequest { type: "import"; name: string; text: string }

if (typeof self !== "undefined" && typeof document === "undefined") {
  self.addEventListener("message", ({ data }: MessageEvent<ImportRequest>) => {
    if (data?.type !== "import") return;
    let projected: ReturnType<typeof parseExport>;
    const failed = () => self.postMessage({
      type: "error", what: "The catalogue could not load. Check your connection and import the file again.",
    });
    try {
      projected = parseExport(data.text);
    } catch (error) {
      self.postMessage({ type: "error", what: error instanceof Error ? error.message : "Check the export format." });
      return;
    } finally {
      data.text = "";
    }
    void matchExport(projected, catalogueMaps,
      (done, total) => self.postMessage({ type: "progress", done, total }))
      .then(result => self.postMessage(result), error => { console.error(error); failed(); });
  });
}
