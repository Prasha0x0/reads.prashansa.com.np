"use strict";

const title = "Pustak in ten minutes";
const site = "https://reads.prashansa.com.np";
const takeaway = text => [{ text, italic: true }];
const foot = text => [
  { kind: "note", text: takeaway(text), x: 44, y: 474, w: 868 },
];
const notes = (reader, engineer, evidence) =>
  `New to this? ${reader}\n\nFor engineers: ${engineer}${evidence ? `\n\n${evidence}` : ""}`;

module.exports = {
  title,
  footer: `Pustak  |  ${title}  |  December 2026`,
  sections: [
    {
      title: "The result",
      slides: [
        {
          type: "title", title: "Pustak keeps book picks on your device",
          subtitle: "Bring a shelf, find a book and see why it appeared.",
          byline: "Prashansa Tuladhar", date: "December 2026", visual: "layers",
          notes: notes("Mira is a fictional reader with Jane Eyre, Persuasion, Blue Mimosa, The Hobbit, and Cosmos. She wants something to read tonight.",
            "The release contains a public catalogue and model files. The browser downloads those files and ranks books against the local shelf."),
        },
        {
          type: "stats", title: "What it takes to get a useful pick",
          stats: [
            { big: "{{sb:goodreads.gain_vs_best_baseline}}%", label: "Relative NDCG change", sub: "Goodreads vs best tuned baseline", tone: "highlight" },
            { big: "{{sb:site.s3a.cold_ms}}", label: "Cold import wait", sub: "Milliseconds to first picks" },
            { big: "{{sb:site.s8.first_load_kb}}", label: "First download", sub: "Kilobytes on first load" },
          ],
          caption: takeaway("Goodreads absolute NDCG difference and paired interval: {{sb:goodreads.gain_ci}}."),
          notes: notes("The ranking test rewards a method when it puts a hidden favourite near the top. The other cards show the wait after a fixed library import and the size of the first page download.",
            "The percentage is relative to the best tuned baseline. The interval uses absolute NDCG units. The import test starts with an empty cache on a throttled connection. The download size comes from the matched site test.",
            "Ranking {{run:goodreads.gain_ci}}. Import {{run:site.s3a}}. Download {{run:site.s8}}."),
        },
        {
          type: "statement", title: "Mira can check why a book appeared",
          headline: "Which book on my shelf helped me find this?",
          body: "Mira opens a pick and reads its reason. She can follow the connection back to a book she knows.",
          extras: foot("Mira can import her library without an account."),
          notes: notes("Suppose Mira sees an unexpected title. She can see whether Persuasion, Cosmos or another book on her shelf helped it appear.",
            "Import drops reviews and private notes. The browser scores the shelf locally. Optional covers send a cover id. Optional summaries send an article title. No external requests disables both."),
        },
      ],
    },
    {
      title: "Design and evidence",
      slides: [
        {
          type: "compare", title: "Start with a book or a mood",
          left: { heading: "Bring your shelf", items: ["Import your library or pick books you know.", "Review the matches.", "Read the shelf book named in a reason."] },
          right: { heading: "Describe a mood", items: ["Type a phrase like 'stars and planets'.", "Open a matching book.", "Look for a subject that fits your words."] },
          verdict: takeaway("Narrow your picks by available edition language, year or genre."),
          notes: notes("Mira can start with Cosmos or describe what interests her about it. A mood result can name a catalogue subject when it closely matches her words.",
            "Both tracks use the distilled static q4 query encoder and shared mood book vectors. The M4 test calls the shipped browser encoder through Node.js. It scores student and teacher queries against the same packed book rows.",
            "docs/MODELS.md and SCOREBOARD.md, query results."),
        },
        {
          type: "flow", title: "The browser combines model and shelf", cols: 5, rows: 1,
          nodes: [
            { id: "catalogue", label: "Catalogue", sub: "Shared works", col: 0, row: 0 },
            { id: "train", label: "Train", sub: "Reading histories", col: 1, row: 0 },
            { id: "export", label: "Export", sub: "Public files", col: 2, row: 0 },
            { id: "browser", label: "Browser", sub: "Add local shelf", col: 3, row: 0 },
            { id: "pick", label: "Pick", sub: "Read the reason", col: 4, row: 0, tone: "highlight" },
          ],
          edges: [{ from: "catalogue", to: "train" }, { from: "train", to: "export" }, { from: "export", to: "browser" }, { from: "browser", to: "pick" }],
          caption: takeaway("Mira's shelf enters the calculation after the public files reach her device."),
          notes: notes("Follow the boxes to the browser. This is where books that Mira knows start to affect what she sees.",
            "Validation selects binary or rating weights for each track. The scorer combines shared reading, text similarity and popularity. It excludes known works. Session feedback adds a learned correction.",
            "docs/ARCHITECTURE.md"),
        },
        {
          type: "table", title: "How well did the test find hidden likes?",
          columns: ["Track", "Best tuned baseline", "Baseline NDCG", "Hybrid gain [interval]"],
          rows: [
            ["Open", "{{sb:open.best_baseline.name}}", "{{sb:open.best_baseline.ndcg@20}}", "{{sb:open.gain_ci}}"],
            ["Goodreads", "{{sb:goodreads.best_baseline.name}}", "{{sb:goodreads.best_baseline.ndcg@20}}", "{{sb:goodreads.gain_ci}}"],
          ],
          caption: takeaway("The open interval crosses zero. On Goodreads the hybrid is slightly ahead of ials. Its interval also crosses zero."),
          notes: notes("Each method sees the same part of a test reader's shelf. A hidden favourite earns more credit when it appears early in the list.",
            "Freeze settings on validation readers. Select the best eligible tuned baseline by mean test NDCG. Average seeds within reader and resample paired differences. Check M1 for Goodreads SASRec seed coverage.",
            "Open {{run:open.gain_ci}}. Goodreads {{run:goodreads.gain_ci}}."),
        },
        {
          type: "chart", title: "Find books that fewer people read",
          chart: { kind: "line", categories: ["Low", "Middle", "High"], unit: "Open track, gems setting",
            series: [
              { name: "NDCG", values: [
                Number("{{sb:open.gems.low.ndcg}}"), Number("{{sb:open.gems.mid.ndcg}}"), Number("{{sb:open.gems.high.ndcg}}"),
              ] },
              { name: "Tail share", values: [
                Number("{{sb:open.gems.low.tail}}"), Number("{{sb:open.gems.mid.tail}}"), Number("{{sb:open.gems.high.tail}}"),
              ] },
            ] },
          caption: takeaway("Hidden gems meets its target for less popular picks and ranking quality."),
          notes: notes("Move toward Hidden gems to give less popular books a turn. The tail-share line shows their share of the picks. NDCG shows how well the list still finds hidden favourites.",
            "Hidden gems re-ranks a wider pool of unseen works with a calibrated popularity term. Variety stays fixed in this open-track sweep. M3 passes the checks on the change in tail share and the relative NDCG loss.",
            "Open gems runs, low to high: {{run:open.gems.low.tail}}, {{run:open.gems.mid.tail}}, {{run:open.gems.high.tail}}."),
        },
        {
          type: "stats", title: "Both sites face the same clock",
          stats: [
            { big: "{{sb:site.s8.ttfr_ms}}", label: "Pustak first pick", sub: "Milliseconds", tone: "highlight" },
            { big: "{{sb:reference.ttfr_ms}}", label: "Reference first pick", sub: "Milliseconds" },
            { big: "{{sb:site.s8.first_load_kb}}", label: "Pustak first load", sub: "Kilobytes" },
            { big: "{{sb:reference.first_load_kb}}", label: "Reference first load", sub: "Kilobytes" },
          ],
          caption: takeaway("Both sites ran with the same script on the same host and day."),
          notes: notes("Compare wait times, then download sizes. A reader on a slow connection may care about both.",
            "The clock stops at the first recommendation. First-load bytes measure the initial transfer. The cold-import fixture has its own clock and network settings.",
            "Pustak {{run:site.s8}}. Reference {{run:reference}}."),
        },
      ],
    },
    {
      title: "Use the release",
      slides: [
        {
          type: "cards", title: "Keep your own reading shelves", columns: 2, rows: 2,
          cards: [
            { heading: "My shelves", body: "Move books between Want to read, Currently reading and Read." },
            { heading: "Ratings", body: "Set or clear a rating. Undo your last edit." },
            { heading: "Download", body: "Save your shelves as a Goodreads CSV." },
            { heading: "Share picks", body: "Choose up to 10 picks and copy the link." },
          ],
          caption: takeaway("Your shelves and ratings stay in your browser. A shared link shows the books you chose."),
          notes: notes("Mira can move Persuasion to Read and give it a rating. To send a friend some picks, she chooses the titles for that list.",
            "The browser creates the CSV locally. Only the selected public work keys appear after # in a list link. Anyone with the link can see that selection. The browser omits the fragment from requests to the server."),
        },
        {
          type: "image", title: "Read a classic in your browser",
          image: "assets/shot-reader.webp", alt: "A chapter of an available public-domain edition open in the Pustak reader.",
          side: ["Open a book page.", "Choose the reader when a text is available.", "Read the edition credits and licence.", "Return offline after the browser saves the text."],
          caption: takeaway(site),
          notes: notes("Pustak serves selected Standard Ebooks and Project Gutenberg texts from its own domain. These works are in the US public domain. Outside the US, check local copyright law.",
            "The browser checks the text's SHA-256 digest and caches it when storage is available. Standard Ebooks editions keep the credits, source links, licence, colophon and uncopyright text in the last chapter."),
        },
        {
          type: "statement", title: "What can a hidden shelf tell us?",
          headline: "The test can check whether it found a recorded favourite.",
          body: "Mira can also enjoy a book that never appeared on her shelf. Only she can say whether a new pick suits her.",
          extras: foot("The scoreboard lists the methods and books in each comparison."),
          notes: notes("Think of a book you discovered by chance. Until you recorded it, the test could not count it as one of your favourites.",
            "Goodreads SASRec uses each reader's visible events in time order. SANSA exceeded memory on Goodreads. Both candidate sets exceeded the EASE limit. The published ranking test uses training works and reserved cold works.",
            "docs/EVALUATION.md and SCOREBOARD.md"),
        },
        {
          type: "closing", title: "Try a book you know",
          headline: "Bring a shelf or describe what you want to read.",
          points: ["Open a pick and check its reason.", "Save a book to Want to read.", "Find the results, notebooks and deployment steps in the project."],
          links: [site, "SCOREBOARD.md", "README.md"],
          notes: notes("Start with a book you know or a subject you like. Open a recommendation and decide whether to save it or start reading.",
            "The open release includes the catalogue, shareable interactions, weights and frozen splits. Follow source licences. The README links the notebooks and the full repository deployment procedure."),
        },
      ],
    },
  ],
};
