import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import Papa from "papaparse";
import { cleanIsbn } from "../../src/lib/isbn.ts";
import { detectFormat } from "../../src/lib/match.ts";
import type { ImportMaps } from "../../src/lib/match.ts";
import { normAuthor, normTitle } from "../../src/lib/text.ts";
import { importLibrary } from "../../src/workers/importer.ts";

const maps: ImportMaps = {
  isbn: key => key === 9780439023481n ? 0 : -1,
  gr: key => key === 9007199254740993n ? 1 : -1,
  title: key => key === "river|a rai" ? 2 : -1,
  work: key => key === "OL17W" ? 3 : -1,
};

const goodreads = ("Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating," +
  "Average Rating,Publisher,Binding,Number of Pages,Year Published,Original Publication Year," +
  "Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review," +
  "Spoiler,Private Notes,Read Count,Owned Copies").split(",");

function csv(header: string[], ...rows: Record<string, string>[]): string {
  return Papa.unparse([header, ...rows.map(row => header.map(key => row[key] ?? ""))]);
}

test("goodreads_23_and_24_columns", async () => {
  const book = { "Book Id": "9007199254740993", Title: "River", Author: "A Rai",
    ISBN: '="0439023483"', "My Rating": "5", "Exclusive Shelf": "read", "Date Read": "2025/3/1" };
  for (const header of [goodreads.slice(0, 23), [...goodreads].reverse()]) {
    const result = await importLibrary(csv(header, book, { ...book, ISBN: '=""' },
      { ...book, ISBN: "", "Book Id": "" }), maps);
    assert.equal(result.format, "goodreads");
    assert.deepEqual(result.matched.map(({ id, how }) => [id, how]),
      [[0, "isbn"], [1, "goodreads"], [2, "title"]]);
    assert.equal(result.matched[0].rating, 5);
    assert.equal(result.matched[0].date, "2025-03-01");
  }
});

test("goodreads_old_shelves_column", async () => {
  for (const field of ["Bookshelves", "Shelves"]) {
    const result = await importLibrary(csv(["Title", "Author", "Book Id", field],
      { Title: "River", Author: "A Rai", [field]: "favorites, to-read" }), maps);
    assert.equal(result.matched[0].shelf, "to_read");
  }
});

test("isbn_formula_and_empty", () => {
  assert.equal(cleanIsbn('="0439023483"'), "9780439023481");
  assert.equal(cleanIsbn("0-8044-2957-x"), "9780804429573");
  assert.equal(cleanIsbn("43965492"), cleanIsbn("0043965492"));
  assert.equal(cleanIsbn("978-0-439-02348-1"), "9780439023481");
  for (const bad of ['=""', "", "9780439023482", "0439023484", "9.78043902348e+12"]) {
    assert.equal(cleanIsbn(bad), null);
  }
});

test("bom_and_crlf", async () => {
  const text = "\uFEFFTitle,Author,My Rating\r\nRiver,A Rai,3\r\n\r\nUnknown,A Rai,1\r\n";
  const result = await importLibrary(text, maps);
  assert.equal(result.matched.length, 1);
  assert.equal(result.unmatched.length, 1);
  assert.equal(result.unmatched[0].title, "Unknown");
});

test("quoted_newline_review_dropped", async () => {
  const text = csv(["My Review", "Author", "Title", "Book Id"],
    { "My Review": 'Part one,\r\n"Part two"', Author: "A Rai", Title: "River" });
  const result = await importLibrary(text, maps);
  assert.deepEqual(result.matched.map(book => book.id), [2]);
  assert.equal(result.unmatched.length, 0);
  assert.doesNotMatch(JSON.stringify(result), /Part one|Part two/);
});

test("storygraph_uid_not_isbn_falls_to_title", async () => {
  const header = ["Read Status", "ISBN/UID", "Title", "Authors", "Star Rating"];
  const rows = ["read", "to-read", "currently-reading", "did-not-finish"].map((status, i) => ({
    "Read Status": status, "ISBN/UID": "9007199254740993", Title: "The River",
    Authors: "A Rai, B Shah", "Star Rating": ["3.75", "0.5", "4.5", ""][i],
  }));
  const result = await importLibrary(csv(header, ...rows), { ...maps,
    isbn: () => assert.fail("Invalid UID reached ISBN lookup"),
    gr: () => assert.fail("StoryGraph UID reached Goodreads lookup") });
  assert.equal(result.format, "storygraph");
  assert.deepEqual(result.matched.map(book => [book.how, book.rating, book.shelf]), [
    ["title", 4, "read"], ["title", 1, "to_read"], ["title", 5, "current"], ["title", 0, "dnf"],
  ]);
});

test("librarything_tab", async () => {
  const result = await importLibrary("Title\tPrimary Author\tISBNs\tRating\tCollections\tDate Read\n" +
    "River\tRai, A\t[0123456789, 0439023483, 9780439023481]\t4\tYour library\t2024-03-01\n" +
    "River\tRai, A\t[]\t\tWishlist\t", maps);
  assert.equal(result.format, "librarything");
  assert.deepEqual(result.matched.map(book => [book.how, book.shelf]), [
    ["isbn", "read"], ["title", "to_read"],
  ]);
  assert.equal(result.matched[0].date, "2024-03-01");
});

test("openlibrary_work_ids_exact", async () => {
  for (const [work, shelf] of [["Work Id", "Bookshelf"], ["work_id", "shelf"]]) {
    const header = [work, shelf, "Title", "Authors"];
    const rows = ["OL17W", "/works/OL17W", "OL017W", "OL17M", "OL17Wjunk", ""].map(id => ({
      [work]: id, [shelf]: "Currently Reading", Title: "River", Authors: "A Rai",
    }));
    const result = await importLibrary(csv(header, ...rows), maps);
    assert.equal(result.format, "openlibrary");
    assert.deepEqual(result.matched.map(book => [book.how, book.id, book.shelf]), [
      ["work", 3, "current"], ["work", 3, "current"], ["title", 2, "current"],
    ]);
    assert.equal(result.unmatched.length, 3);
  }
});

test("five_thousand_rows_under_2s", async () => {
  const count = 5100;
  const text = "Book Id,Title,Author,My Rating\n" + "0,River,A Rai,4\n".repeat(count);
  const events: number[][] = [];
  const start = performance.now();
  const result = await importLibrary(text, maps, (done, total) => events.push([done, total]));
  const elapsed = performance.now() - start;
  assert.equal(result.matched.length, count);
  assert.equal(result.unmatched.length, 0);
  assert.deepEqual(events[0], [0, count]);
  assert.deepEqual(events.at(-1), [count, count]);
  assert.ok(elapsed < 2000, `Import took ${elapsed} ms`);
});

test("review_text_never_stored", async () => {
  const fields = ["My Review", "Review", "Private Notes", "Spoiler", "Content Warning Description"];
  const privateValues = Object.fromEntries(fields.map((field, i) => [field, `private-sentinel-${i}`]));
  const progress: number[][] = [];
  const result = await importLibrary(csv([...fields, "Title", "Author", "Book Id"],
    { ...privateValues, Title: "River", Author: "A Rai" },
    { ...privateValues, Title: "Unmatched", Author: "Another" }), maps,
    (done, total) => progress.push([done, total]));
  assert.equal(result.droppedPrivateFields, true);
  assert.deepEqual(Object.keys(result.matched[0]).sort(), ["date", "how", "id", "rating", "shelf"]);
  assert.deepEqual(Object.keys(result.unmatched[0]).sort(), ["author", "reason", "title"]);
  assert.doesNotMatch(JSON.stringify([progress, result]), /private-sentinel|My Review|Private Notes/);
});

test("text_golden_matches", () => {
  const path = new URL("../fixtures/text-golden.json", import.meta.url);
  const cases: { normTitle: [string | null, string][]; normAuthor: [string | null, string][] } =
    JSON.parse(readFileSync(path, "utf8"));
  assert.equal(cases.normTitle.length + cases.normAuthor.length, 60);
  for (const [value, expected] of cases.normTitle) assert.equal(normTitle(value), expected);
  for (const [value, expected] of cases.normAuthor) assert.equal(normAuthor(value), expected);
});

test("example_exports_have_expected_row_counts", async () => {
  const examples = [
    ["goodreads_library_export.csv", "goodreads", 40],
    ["storygraph_export.csv", "storygraph", 30],
    ["librarything_export.tsv", "librarything", 20],
    ["openlibrary_readinglog.csv", "openlibrary", 20],
  ] as const;
  for (const [file, format, count] of examples) {
    const text = readFileSync(new URL(`../../../examples/${file}`, import.meta.url), "utf8");
    const result = await importLibrary(text, maps);
    assert.equal(result.format, format);
    assert.equal(result.matched.length + result.unmatched.length, count);
  }
  assert.equal(detectFormat(["Title", "Notes"]), null);
});
