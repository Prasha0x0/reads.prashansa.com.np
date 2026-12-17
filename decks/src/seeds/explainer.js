"use strict";

const title = "How a book finds its reader";
const shelf = "Jane Eyre, Persuasion, Blue Mimosa, The Hobbit, and Cosmos";
const reader = "Mira is fictional. Her shelf is a teaching example.";
const notes = (intro, detail, source) =>
  `New to this? ${intro}\n\nFor engineers: ${detail}${source ? `\n\n${source}` : ""}`;
const italic = text => [{ text, italic: true }];
const foot = text => [{
  kind: "note", text: italic(text), x: 44, y: 474, w: 868,
}];

module.exports = {
  title,
  footer: "Pustak  |  How a book finds its reader  |  December 2026",
  sections: [
    {
      title: "Meet Mira",
      slides: [
        {
          type: "title", title, subtitle: "Follow Mira's shelf from a book list to a pick she can check.",
          byline: "Prashansa Tuladhar", date: "December 2026",
          extras: [
            { kind: "note", text: [{ text: "▉", color: "DAE7EE" }], x: 690, y: 278, w: 24 },
            { kind: "note", text: [{ text: "▉", color: "F0DBD6" }], x: 705, y: 278, w: 24 },
            { kind: "note", text: [{ text: "▉", color: "E4EFE5" }], x: 720, y: 278, w: 24 },
            { kind: "note", text: [{ text: "▉", color: "DAE7EE" }], x: 735, y: 278, w: 24 },
            { kind: "note", text: [{ text: "▉", color: "F0DBD6" }], x: 750, y: 278, w: 24 },
          ],
          notes: notes(`${reader} Ask the room what they would need to know to suggest her next book.`,
            "Follow the boundary between the Python build and the browser. The build prepares files that any reader can use. Only the browser combines them with Mira's shelf.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "statement", title: "Five books in, what comes next?",
          headline: "Mira likes books that look quite different.",
          body: shelf + ".",
          extras: foot("A shelf can give a book more than one way to match."),
          notes: notes(`${reader} Jane Eyre and Persuasion are classics. Parijat wrote Blue Mimosa in Nepali. Mira read it in English. The Hobbit is fantasy. Cosmos is science.`,
            "Each title stands for a work. A matched translation can share a work id with another edition. Check the import matches before using the profile."),
        },
        {
          type: "agenda", title: "Follow a pick",
          items: [
            { badge: "A", label: "What connects books?", minutes: "The shelf" },
            { badge: "B", label: "Why this pick?", minutes: "The score" },
            { badge: "C", label: "Can we trust it?", minutes: "The test" },
            { badge: "D", label: "Try your shelf", minutes: "The site" },
          ],
          extras: foot("Start with the books and end with a test you can repeat."),
          notes: notes("Keep Mira's shelf in mind. First look for links among books. Then see how much a link counts when the site makes a list.",
            "Track the inputs to each stage. The model run uses training readers. The test run uses held-out readers. The live site uses the current reader's local profile."),
        },
      ],
    },
    {
      title: "Why picks feel wrong",
      slides: [
        {
          type: "cards", title: "What makes readers stop?",
          columns: 2, rows: 2,
          cards: [
            { heading: "Familiar titles", body: "The same hits fill the list." },
            { heading: "Missing reason", body: "A pick appears with no link to the shelf." },
            { heading: "Private history", body: "Readers worry about who can sell their data." },
            { heading: "Sign-up wall", body: "An account form stands between a reader and a book." },
          ],
          caption: italic("A reader needs a reason to share a shelf, even with an app."),
          notes: notes("Ask which problem would make Mira close the page. Someone who wants a less familiar book may still want to know why it belongs on the list.",
            "These are reported concerns. They describe design needs. They do not establish how often a complaint occurs or whether a particular service sells data.", "Source: R5-landscape.md, section 3.2"),
        },
        {
          type: "stats", title: "The wait before the first pick",
          stats: [
            { big: "{{sb:reference.ttfr_ms}}", label: "Wait for picks", sub: "Reference site, ms" },
            { big: "{{sb:reference.first_load_kb}}", label: "First load", sub: "Reference site, kB" },
            { big: "{{sb:site.s8.ttfr_ms}}", label: "Wait for picks", sub: "Pustak, ms", tone: "highlight" },
          ],
          caption: italic("Time the wait until a reader can see a recommendation."),
          notes: notes("A page can show its heading while the reader still waits for a book. The clock for first picks stops when a recommendation appears.",
            "Use the reference and Pustak measurements from the same host, script and day. Elapsed time includes startup and all other work before the pick. It does not isolate server wake time.",
            "run: {{run:reference}}\nrun: {{run:site.s8}}"),
        },
      ],
    },
    {
      title: "Read the shelf",
      slides: [
        {
          type: "cards", title: "What can connect two books?",
          cards: [
            { heading: "Popularity", body: "How often does a work appear in the source data?" },
            { heading: "Co-reading", body: "Which works appear on the same readers' shelves?" },
            { heading: "Text", body: "Which works have similar descriptions or subjects?" },
          ],
          caption: italic("A book with few readers can still have text that matches."),
          notes: notes("Think about Cosmos. Many people may have read it. Some may also have read a given candidate. The candidate may also share its subject. Each observation answers a different question.",
            "The popularity prior belongs to the selected track. Neighbour rows carry collaborative evidence. The text encoder supplies a vector for each work.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "table", title: "Turn a shelf into a row",
          columns: ["Reader", "Jane Eyre", "Persuasion", "Blue Mimosa", "The Hobbit", "Cosmos"],
          rows: [["Mira", "Liked", "Liked", "Read", "Liked", "Read"]],
          caption: italic("Each cell records what a reader told us about one work."),
          notes: notes(`${reader} Read across the row. Mira marked some books as liked and left others as read. An empty cell elsewhere would mean that we lack an observation.`,
            "A reader by work table is usually sparse. Store the observed interactions. During evaluation, retain negative feedback in the known part of the history.", "Source: docs/EVALUATION.md"),
        },
        {
          type: "flow", title: "How co-reading gets a weight", cols: 4, rows: 1,
          nodes: [
            { id: "s", label: "Training shelves", col: 0, row: 0 },
            { id: "p", label: "Book pairs", sub: "Shared readers", col: 1, row: 0 },
            { id: "w", label: "Pair weight", col: 2, row: 0 },
            { id: "c", label: "Candidate score", col: 3, row: 0, tone: "highlight" },
          ],
          edges: [{ from: "s", to: "p" }, { from: "p", to: "w" }, { from: "w", to: "c" }],
          caption: italic("Add the weighted links from the reader's shelf to each candidate."),
          notes: notes("Suppose a candidate often appears with Persuasion. That shared reading can give it a link to Mira. Another book on her shelf can add a link to the same candidate.",
            "For an item-item score, multiply each known work's profile weight by its link to the candidate, then sum the contributions. Use the trained neighbour weights for the chosen track."),
        },
      ],
    },
    {
      title: "Words as numbers",
      slides: [
        {
          type: "flow", title: "Give a book a place in space", cols: 3, rows: 1,
          nodes: [
            { id: "t", label: "Book text", sub: "Stars and planets", col: 0, row: 0 },
            { id: "e", label: "Text encoder", col: 1, row: 0 },
            { id: "v", label: "Vector", sub: "List of numbers", col: 2, row: 0 },
          ], edges: [{ from: "t", to: "e" }, { from: "e", to: "v" }],
          caption: italic("The encoder lets the scorer compare descriptions as numbers."),
          notes: notes("Use the phrase 'stars and planets' as an example of text about Cosmos. A text encoder turns words into a list of numbers. Another description goes through the same encoder.",
            "The build computes work vectors before export. Compare vectors in the same model space. A single coordinate does not have to stand for a named subject.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "image", title: "Find nearby books on the map",
          image: "assets/app/taste-map.png",
          alt: "Crop of the taste map with nearby work points and a cluster label.",
          side: ["Find a cluster.", "Look at its label.", "Open a nearby work."],
          caption: italic("A nearby point is a book worth a closer look."),
          notes: notes("Pick a point near a cluster label and open its book. Read the description. Ask whether the words help explain why the work appears near its neighbours.",
            "The layout build exports coordinates and cluster labels. The map projects a richer space onto a page. Screen distance approximates similarity and cannot reproduce every ranking.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "compare", title: "Teach the encoder from shelves",
          left: { heading: "Base encoder", items: ["Uses existing text weights.", "Open cold recall: {{sb:open.base.cold_recall@50}}", "Goodreads: {{sb:goodreads.base.cold_recall@50}}"] },
          right: { heading: "Fine-tuned encoder", items: ["Learns from training pairs.", "Open cold recall: {{sb:open.finetuned.cold_recall@50}}", "Goodreads: {{sb:goodreads.finetuned.cold_recall@50}}"] },
          verdict: italic("Test the change on books whose reading links were hidden during training."),
          notes: notes("Some books share readers even when their descriptions use different words. The training pairs teach the text encoder to look for this kind of link.",
            "M2 tests cold-work recall at the published cutoff. Both encoders rank the same candidates. Use the lower bound of the paired difference to judge a gain.",
            "run: {{run:open.m2}}\nrun: {{run:goodreads.m2}}"),
        },
      ],
    },
    {
      title: "Build a list",
      slides: [
        {
          type: "steps", title: "What goes into one score?",
          steps: [
            { heading: "Reading links", body: "Collect the weighted links from known works." },
            { heading: "Text match", body: "Add the weighted text match to the shelf." },
            { heading: "Popularity", body: "Add the work's weighted popularity score." },
          ],
          caption: italic("Weight the parts, add them, then rank the books Mira has yet to read."),
          notes: notes("A candidate can earn part of its score through Persuasion and another part through its own description. A popularity term also helps set its place.",
            "The scorer combines collaborative, text and popularity terms. It masks profile works. The variety control acts on the list, after the candidate scores exist.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "flow", title: "Why did this book appear?", cols: 3, rows: 3,
          nodes: [
            { id: "j", label: "Jane Eyre", col: 0, row: 0 },
            { id: "p", label: "Persuasion", col: 0, row: 2 },
            { id: "c", label: "Jane Austen's Emma", sub: "Example pick", col: 1, row: 1 },
            { id: "r", label: "Shown reason", sub: "Persuasion contributed", col: 2, row: 1, tone: "highlight" },
          ],
          edges: [{ from: "j", to: "c" }, { from: "p", to: "c" }, { from: "c", to: "r" }],
          caption: italic("Name a shelf book whose contribution the scorer can trace."),
          notes: notes(`${reader} Suppose Jane Eyre and Persuasion both contribute to Emma. In this illustration the reason names Persuasion. Emma is a candidate outside Mira's shelf.`,
            "This trace illustrates the rule. It is not a measured recommendation. For a live result, inspect the contribution attached to the returned work before showing its reason.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "chart", title: "Two ways to change a list",
          chart: { kind: "line", categories: ["Low", "Middle", "High"], unit: "Open track, control setting",
            series: [
              { name: "Gems: tail share", values: ["{{sb:open.gems.low.tail}}", "{{sb:open.gems.mid.tail}}", "{{sb:open.gems.high.tail}}"] },
              { name: "Variety: diversity", values: ["{{sb:open.variety.low.diversity}}", "{{sb:open.variety.mid.diversity}}", "{{sb:open.variety.high.diversity}}"] },
            ] },
          caption: italic("Move gems for less familiar titles and variety for a wider mix."),
          notes: notes("Mira may want a less popular book that still fits her usual taste. Another day she may want books that differ from one another. The controls let her ask for either change.",
            "Each curve sweeps one control with the other fixed. Tail share measures picks outside the most popular group. Diversity measures distance within a list. Compare changes along each curve.",
            "run: {{run:open.sliders}}"),
        },
      ],
    },
    {
      title: "Learn from a click",
      slides: [
        {
          type: "steps", title: "What a thumb changes",
          steps: [
            { heading: "Vote", body: "Mira gives a pick a thumb up or down." },
            { heading: "Update", body: "Change the session's estimate of what she likes." },
            { heading: "Explore", body: "Sometimes try a match with an uncertain score." },
          ],
          caption: italic("A vote helps choose the next pick in this session."),
          notes: notes("A thumb down on a science pick can change what Mira sees next. A small decision rule, called a bandit, can also try a book about which it has little evidence.",
            "The site uses an item projection for session updates. A greedy rule chooses the highest current estimate. Thompson sampling draws a plausible estimate before choosing.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "chart", title: "Does exploration help here?",
          chart: { kind: "bar", categories: ["No update", "Greedy", "Thompson"],
            unit: "Hit rate at the test horizon", valueFormat: "0.0%",
            series: [
              { name: "Open", values: ["{{sb:open.m5.static}}", "{{sb:open.m5.greedy}}", "{{sb:open.m5.thompson}}"] },
              { name: "Goodreads", values: ["{{sb:goodreads.m5.static}}", "{{sb:goodreads.m5.greedy}}", "{{sb:goodreads.m5.thompson}}"] },
            ] },
          caption: italic("{{sb:m5.finding}}"),
          notes: notes("The simulator gives a positive response when it finds the pick in a reader's hidden books. Read the greedy bar along with the other bars. Equal heights mean equal observed hit rates.",
            "M5 compares Thompson with no update at the ten-step checkpoint. Report greedy even if it ties or leads. A held-out read is a proxy for a response to a live recommendation.",
            "run: {{run:open.m5}}\nrun: {{run:goodreads.m5}}"),
        },
      ],
    },
    {
      title: "Keep the shelf local",
      slides: [
        {
          type: "timeline", title: "What loads when?",
          phases: [
            { label: "Page", when: "On arrival", items: ["Draw the shell."] },
            { label: "Search", when: "On demand", items: ["Index popular titles first."] },
            { label: "Picks", when: "After import", items: ["Load short vectors.", "Then load full parts."] },
            { label: "Mood", when: "On text query", items: ["Load the query encoder."] },
          ],
          extras: foot("Each action requests the files it needs."),
          notes: notes("Mira can see the page before it loads the book model. Her first list uses small files. A complete list replaces it when the full files arrive.",
            "Search and scoring have independent workers. Import reads selected lookup buckets. The scorer sends a complete short-vector list before requesting full vectors, scales and neighbour rows.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "chips", title: "Which details stay here?",
          chips: [
            { label: "Library", tone: "ok", text: "The import worker reads the file on this device." },
            { label: "Search", tone: "ok", text: "Mood text stays in the browser." },
            { label: "Votes", tone: "ok", text: "Feedback changes the local session." },
          ],
          callout: { heading: "Optional pictures and summaries", body: "Switch on No external requests to block both." },
          extras: foot("Mira can use her shelf without sending her library to a scoring service."),
          notes: notes("Reviews and private notes are dropped during import. Optional covers send a cover id. A book page can request a Wikipedia summary by article title.",
            "IndexedDB stores the profile and settings, with a memory fallback. The site has no accounts, cookies or analytics. The reader can export or clear the profile.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "stats", title: "Compare speed on the same day",
          stats: [
            { big: "{{sb:site.s8.ttfr_ms}}", label: "Pustak first pick", sub: "ms", tone: "highlight" },
            { big: "{{sb:reference.ttfr_ms}}", label: "Reference first pick", sub: "ms" },
            { big: "{{sb:site.s8.first_load_kb}}", label: "Pustak first load", sub: "kB" },
            { big: "{{sb:reference.first_load_kb}}", label: "Reference first load", sub: "kB" },
          ],
          caption: italic("Use the same script, host and day for both sites."),
          notes: notes("Compare the wait times first. Then compare the amount each page downloads on its first load. These measurements answer different questions.",
            "S8 uses a matched reference test. The separate cold-import test takes {{sb:site.s3a.cold_ms}} ms for Pustak on the fixed import fixture. Keep its clock and network preset separate from S8.",
            "run: {{run:site.s8}}\nrun: {{run:reference}}\nrun: {{run:site.s3a}}"),
        },
      ],
    },
    {
      title: "Test the picks",
      slides: [
        {
          type: "steps", title: "Give each model the same test",
          steps: [
            { heading: "Separate readers", body: "Keep test readers out of training and tuning." },
            { heading: "Hide books", body: "Show early books and hold later likes back." },
            { heading: "Compare ranks", body: "Use the same candidates and tuned baselines." },
          ],
          caption: italic("A useful list puts a new reader's hidden likes near the top."),
          notes: notes("Imagine covering part of a shelf. Give each method the same visible books. Uncover the rest after the methods have returned their lists.",
            "Match split digests. Select settings on validation readers and freeze them before testing. Rank training works plus reserved cold works. Mask known works before measuring hits.", "Source: docs/EVALUATION.md"),
        },
        {
          type: "table", title: "Where did the hidden books rank?",
          columns: ["Track", "Best baseline", "Baseline NDCG", "Hybrid NDCG", "Gain interval"],
          widths: [1, 1.4, 1.1, 1.1, 1.4],
          rows: [
            ["Open", "{{sb:open.best_baseline}}", "{{sb:open.best_baseline.ndcg@20}}", "{{sb:open.pustak-hybrid.ndcg@20}}", "{{sb:open.gain_ci}}"],
            ["Goodreads", "{{sb:goodreads.best_baseline}}", "{{sb:goodreads.best_baseline.ndcg@20}}", "{{sb:goodreads.pustak-hybrid.ndcg@20}}", "{{sb:goodreads.gain_ci}}"],
          ],
          caption: italic("Read the interval for the gain within each track."),
          notes: notes("A hit near the top earns more credit. Read across each row. The last cell gives a range for the difference between Pustak and the best tuned baseline.",
            "M1 uses test NDCG at rank twenty. Average seeds within reader. Bootstrap paired reader differences. The target needs a positive lower bound on each track.",
            "run: {{run:open.m1}}\nrun: {{run:goodreads.m1}}"),
        },
        {
          type: "statement", title: "Where the evidence stops",
          headline: "{{sb:acceptance.short_status}}",
          body: "A deferred check still needs evidence. The report gives the scope and reason.",
          extras: foot("Read the target lines before you quote a result."),
          notes: notes("Start with the status on screen. A missing measurement leaves an open question. A deferred target records why the project set it aside.",
            "Read failed and deferred lines in SCOREBOARD.md, including the evidence and scope. A successful command can include a deferral. Full-catalogue ranking remains a separate test.", "Source: SCOREBOARD.md and docs/EVALUATION.md"),
        },
      ],
    },
    {
      title: "Know the data",
      slides: [
        {
          type: "table", title: "Where the books come from",
          columns: ["Source", "Use", "Rights"],
          rows: [
            ["Open Library", "Works, counts, list baskets", "CC0 requested. Source rights apply."],
            ["Wikidata", "Subjects and links", "CC0"],
            ["goodbooks-10k", "Ratings and to-read entries", "CC BY-SA 4.0"],
            ["UCSD Book Graph", "Dated reads for Goodreads", "Academic use. Keep data local."],
          ],
          caption: italic("Check each source before you share a file."),
          notes: notes("Many editions can belong to the same work. The catalogue gives that work a shared id. A source can supply facts about the book or records of reading.",
            "Credit Zygmunt Zajac for goodbooks-10k. Some descriptions carry publisher rights. Cover rights belong to artists and publishers. Wikipedia summaries require attribution and the licence link.", "Source: docs/DATA.md"),
        },
        {
          type: "compare", title: "One shelf, two versions",
          left: { heading: "Open", items: ["goodbooks ratings", "Open Library list baskets", "Open interactions and frozen splits"] },
          right: { heading: "Goodreads", items: ["UCSD reading histories", "Raw data stays local", "Research and personal, non-commercial model use"] },
          verdict: italic("Switch models and the same work ids still identify Mira's books."),
          notes: notes("Mira can keep her shelf when she switches versions. Both versions know the same catalogue. Each learned reading patterns from a different source.",
            "The site discards old model buffers and scores. UCSD terms on trained weights remain unsettled. Choose open for use without the UCSD restriction.", "Source: docs/DATA.md and docs/ARCHITECTURE.md"),
        },
      ],
    },
    {
      title: "Try it",
      slides: [
        {
          type: "image", title: "Try Mira's shelf",
          image: "assets/app/home.png", alt: "Pustak home page with book search and the library import control.",
          side: ["Open the home page.", "Import a library or find titles.", "Review the matches.", "Open a reason on a pick."],
          caption: italic("Check which shelf book helped a pick reach the list."),
          notes: notes(`Use ${shelf}. ${reader} If the import offers a match for review, check the title and author before accepting it.`,
            "Import tries id lookups and then title and author. The first complete list can arrive before the full-score list. Inspect the reason on the current result.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "steps", title: "Make your own copy",
          steps: [
            { heading: "Open Colab", body: "Choose the open track and run the quickstart." },
            { heading: "Fine-tune", body: "Train with book pairs and build new work vectors." },
            { heading: "Deploy", body: "Export the model files and use the README deployment steps." },
          ],
          caption: italic("Training uses Python, and the published site serves static files."),
          notes: notes("Start with the notebook. Try the quickstart before you train. Use the Deploy button or the manual route in the README for your site.",
            "Run embed after changing encoder weights. Export matching model parts and manifest, build the site and run check-site. Check the notebook and deployment evidence in the scoreboard.", "Source: docs/ARCHITECTURE.md and docs/EVALUATION.md"),
        },
      ],
    },
    {
      title: "Close",
      slides: [{
        type: "closing", title: "What to take home", headline: "Start with a shelf you know.",
        points: ["Look for the reading links and the text match.", "Open a pick and trace its reason.", "Keep your library on your device."],
        links: ["Pustak home", "Project README", "Appendix"],
        notes: notes("Ask someone to choose the first thing they would check about a surprising pick. Then try it with a real shelf.",
          "Use the appendix to check the metric, split, file layout or model terms before repeating a claim. SCOREBOARD.md links the measurements to their runs."),
      }],
    },
    {
      title: "Appendix", appendix: true,
      slides: [
        {
          type: "table", title: "Read the metrics", columns: ["Metric", "What it measures"],
          rows: [["Recall", "Share of reachable hidden likes found"], ["NDCG", "Hits with extra credit near top"], ["Tail share", "Picks outside the popular group"], ["Diversity", "Distance between picks in one list"]],
          caption: italic("Choose the measure that answers your question."),
          notes: notes("Recall asks whether a hidden like appeared. NDCG also asks how far down the reader had to look.",
            "Recall divides hits by the smaller of cutoff and holdout size. NDCG divides discounted gain by ideal gain. Diversity subtracts mean pairwise cosine similarity from one.", "Source: docs/EVALUATION.md"),
        },
        {
          type: "steps", title: "Keep test answers hidden",
          steps: [{ heading: "Assign readers", body: "Group by history length and split with a fixed seed." }, { heading: "Cut by time", body: "Separate early evidence from later positives before merging repeats." }, { heading: "Reserve works", body: "Remove cold works from training, baskets and known shelves." }],
          caption: italic("Save the split digest so each model faces the same test."),
          notes: notes("A cold work has no reading history in the training set. The test can still ask the model to find that work from its text.",
            "Open uses raw row order after its order check. If the check fails, hold out a seeded random share and disclose the loss of the time test. UCSD uses update dates with added dates as a fallback.", "Source: docs/EVALUATION.md"),
        },
        {
          type: "table", title: "Files the browser reads", columns: ["File or part", "Purpose"],
          rows: [["manifest.json", "Version, byte counts and digests"], ["Lookup buckets", "Source id to work id"], ["Catalogue parts", "Titles and display fields"], ["vec64 and pop", "First complete list"], ["Vectors, scales, neighbours", "Full scoring"], ["Query encoder", "Mood text to query vector"]],
          caption: italic("Pin one manifest and verify each part before use."),
          notes: notes("The manifest is a list of files for a release. A reader needs only the parts for the action they take.",
            "Fetch the manifest without cache. Check full SHA-256 and byte count. Retry once after refreshing the manifest if a digest fails. Keep the last complete list on a second failure.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "table", title: "Size limits for the site", columns: ["Budget", "Limit", "Scope"],
          rows: [["Home code", "{{sb:budget.shell_kib}} KiB", "Compressed HTML, CSS and JS"], ["Fonts", "{{sb:budget.fonts_kib}} KiB", "First load"], ["Build file", "< {{sb:budget.file_mib}} MiB", "Each file"], ["Model part", "≤ {{sb:budget.part_mib}} MiB", "Each part"], ["Total bytes", "{{sb:budget.total_bytes}}", "Whole build"], ["File count", "{{sb:budget.files}}", "Whole build"]],
          caption: italic("These are release limits. Compare them with the measured build."),
          notes: notes("A small home page helps a reader start quickly. Larger model files load when the reader takes an action.",
            "The home code budget excludes images and counts compressed bytes. Fonts have a separate limit. Whole-build and per-part limits apply to the exported files.", "Source: docs/EVALUATION.md, S1 and S5\nrun: {{run:site.budget}}"),
        },
        {
          type: "table", title: "How the bandit chooses", columns: ["Rule", "Score used to choose a pick"],
          rows: [["No update", "Keep the initial order"], ["Greedy update", "Use the current reward estimate"], ["Thompson sampling", "Draw parameters, then estimate reward"]],
          caption: italic("Sampling lets an uncertain work win a turn."),
          notes: notes("If a work has little evidence, several scores may still be plausible. A sample can give that work a turn. The next vote adds evidence.",
            "In a linear reward model, the item features x and parameters w give an estimate x·w. Greedy uses the estimated parameters. Thompson uses a draw from the parameter distribution. Compare policies at the same horizon.", "Source: docs/EVALUATION.md and docs/ARCHITECTURE.md"),
        },
        {
          type: "table", title: "Read the model cards", columns: ["Card", "Training evidence", "Use condition"],
          rows: [["Open", "Open ratings and list baskets", "Check each source licence"], ["Goodreads", "UCSD interactions", "Research and personal, non-commercial"]],
          caption: italic("The model card travels with the version you choose."),
          notes: notes("A model card tells you where the model learned and how you may use the release. Read the card for your selected version.",
            "The manifest links each version to its card and source runs. Keep UCSD mappings and histories local. Check the derived-file terms separately from the code licence.", "Source: docs/DATA.md and docs/ARCHITECTURE.md"),
        },
        {
          type: "table", title: "Words used in this talk", columns: ["Term", "Meaning"],
          rows: [["Work", "A book across its editions"], ["Profile", "A reader's matched works and feedback"], ["Vector", "An ordered list of numbers"], ["Candidate", "A work the scorer can rank"], ["Fold-in", "Known part of a test shelf"], ["Holdout", "Hidden likes used for scoring"], ["Baseline", "A method used for comparison"]],
          caption: italic("Follow one work from the profile to the test list."),
          notes: notes("An edition is one publication of a book. The catalogue groups editions into works. A candidate is a work that can appear on a list.",
            "Fold-in contains known evidence, including negatives. The holdout contains eligible positives. The scorer masks fold-in works in the candidate ranking.", "Source: docs/DATA.md and docs/EVALUATION.md"),
        },
      ],
    },
  ],
};
