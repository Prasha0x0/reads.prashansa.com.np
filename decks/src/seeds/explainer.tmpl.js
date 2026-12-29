"use strict";

const title = "How a book finds its reader";
const shelf = "Jane Eyre, Persuasion, Blue Mimosa, The Hobbit, and Cosmos";
const site = "https://reads.prashansa.com.np";
const takeaway = text => [{ text, italic: true }];
const foot = text => [
  { kind: "note", text: takeaway(text), x: 44, y: 474, w: 868 },
];
const notes = (reader, engineer, evidence) =>
  `New to this? ${reader}\n\nFor engineers: ${engineer}${evidence ? `\n\n${evidence}` : ""}`;

const spines = ["DAE7EE", "DDD8ED", "F0DBD6", "E4EFE5", "DAE7EE"].map((color, index) => ({
  kind: "note", text: [{ text: "▉", color }], x: 690 + index * 15, y: 278, w: 24,
}));

module.exports = {
  title,
  footer: `Pustak  |  ${title}  |  December 2026`,
  sections: [
    {
      title: "Meet Mira",
      slides: [
        {
          type: "title", title, subtitle: "Follow Mira's shelf to a recommendation she can check.",
          byline: "Prashansa Tuladhar", date: "December 2026", extras: spines,
          notes: notes("Mira is a fictional reader looking for something to read tonight. What would you ask about her shelf before suggesting a book?",
            "The build prepares a public catalogue and model files. The browser uses Mira's shelf when it scores the books."),
        },
        {
          type: "statement", title: "Five books in, what comes next?",
          headline: "Which part of Mira's shelf would you follow?",
          body: shelf + ".",
          extras: foot("Keep the shelf in view as you listen to each reason."),
          notes: notes("Jane Eyre and Persuasion are classics. Mira read Parijat's Blue Mimosa in English translation. She also reads fantasy and science. Choose a starting book and say why.",
            "Each title stands for a catalogue work. Match the edition Mira read before using it in her profile. Her shelf and the examples based on it are fictional."),
        },
        {
          type: "agenda", title: "Follow a pick from shelf to test",
          items: [
            { badge: "A", label: "Find a link between books", minutes: "The shelf" },
            { badge: "B", label: "See how much it counts", minutes: "The score" },
            { badge: "C", label: "Check the evidence", minutes: "The test" },
            { badge: "D", label: "Bring your own books", minutes: "The site" },
          ],
          notes: notes("Follow one shelf book into a recommendation. Open the reason, then ask how often this method finds a book that a reader liked.",
            "Training readers supply examples. Validation readers guide model choices. Test readers supply the final comparison."),
        },
      ],
    },
    {
      title: "Why readers leave",
      slides: [
        {
          type: "cards", title: "Readers want a reason to stay", columns: 2, rows: 2,
          cards: [
            { heading: "Familiar titles", body: "The same bestsellers keep turning up." },
            { heading: "Missing reason", body: "A surprising pick comes with no explanation." },
            { heading: "Private history", body: "Readers worry that someone could sell their library data." },
            { heading: "Account required", body: "A sign-up form blocks the first look." },
          ],
          caption: takeaway("What would make Mira close the page before opening a book?"),
          notes: notes("Choose the concern that matters most to you. A reader who keeps seeing the same bestseller has a different concern from one who wants to protect a shelf.",
            "The landscape review records concerns that readers reported. It does not measure their frequency or show that a named service sold data.",
            "R5-landscape.md, section on reader complaints."),
        },
        {
          type: "stats", title: "The wait lasts until a book appears",
          stats: [
            { big: "{{sb:reference.ttfr_ms}}", label: "Reference wait", sub: "Milliseconds to first pick" },
            { big: "{{sb:site.s8.ttfr_ms}}", label: "Pustak wait", sub: "Milliseconds to first pick", tone: "highlight" },
            { big: "{{sb:reference.first_load_kb}}", label: "Reference download", sub: "Kilobytes on first load" },
          ],
          caption: takeaway("The same-day clock stops when the reader can see a pick."),
          notes: notes("A page heading can appear before a book does. The time cards measure how long a reader waits for that book.",
            "Both sites used the same script and host that day. Elapsed time includes startup, transfer and processing.",
            "Reference {{run:reference}}. Pustak {{run:site.s8}}."),
        },
      ],
    },
    {
      title: "Read the shelf",
      slides: [
        {
          type: "cards", title: "Books can match in different ways",
          cards: [
            { heading: "Popularity", body: "How often do readers choose this book?" },
            { heading: "Shared readers", body: "Who read this book and Persuasion?" },
            { heading: "Book text", body: "Does its description sound like something on Mira's shelf?" },
          ],
          caption: takeaway("Even a book with little reading history has words to compare."),
          notes: notes("Think about Cosmos. Another science book might share readers with Cosmos or describe the same subject.",
            "The selected track supplies popularity counts, links between works and a text vector for each work."),
        },
        {
          type: "table", title: "A row records a reader's shelf",
          columns: ["Reader", "Jane Eyre", "Persuasion", "Blue Mimosa", "The Hobbit", "Cosmos"],
          rows: [["Mira", "Liked", "Liked", "Read", "Liked", "Read"]],
          caption: takeaway("Read across to see what Mira told us about each work."),
          notes: notes("These entries are fictional. Mira liked Persuasion and recorded reading Cosmos. A blank cell would mean there is no record for that reader and book.",
            "Store observed reader and work pairs. Preserve explicit dislikes in the visible part of an evaluation shelf."),
        },
        {
          type: "flow", title: "Shared readers give book links weight", cols: 4, rows: 1,
          nodes: [
            { id: "shelves", label: "Training shelves", col: 0, row: 0 },
            { id: "pairs", label: "Book pairs", sub: "Shared readers", col: 1, row: 0 },
            { id: "weight", label: "Link weight", col: 2, row: 0 },
            { id: "sum", label: "Candidate score", col: 3, row: 0, tone: "highlight" },
          ],
          edges: [{ from: "shelves", to: "pairs" }, { from: "pairs", to: "weight" }, { from: "weight", to: "sum" }],
          caption: takeaway("Several shelf books can contribute to the same candidate."),
          notes: notes("Suppose readers who chose Persuasion also chose a book Mira has yet to read. That gives the candidate a link to her shelf. Jane Eyre might give it another link.",
            "Multiply each link by the weight of its source book in the profile. Add the contributions to get the collaborative score."),
        },
      ],
    },
    {
      title: "Words as numbers",
      slides: [
        {
          type: "flow", title: "How a mood phrase finds a book", cols: 3, rows: 1,
          nodes: [
            { id: "words", label: "Mira's words", sub: "Stars and planets", col: 0, row: 0 },
            { id: "encoder", label: "Query encoder", sub: "Static q4 model", col: 1, row: 0 },
            { id: "books", label: "Book matches", sub: "Shared mood space", col: 2, row: 0, tone: "highlight" },
          ],
          edges: [{ from: "words", to: "encoder" }, { from: "encoder", to: "books" }],
          caption: takeaway("Both tracks compare Mira's phrase with the same mood vectors."),
          notes: notes("Mira can type 'stars and planets' to look for books about a subject she likes in Cosmos. A result can show a catalogue subject that closely matches her words.",
            "A topic encoder supplies book vectors and teaches the smaller q4 query encoder. The browser pools token vectors, projects the query into mood space and scores eligible book rows by dot product. M4 calls the shipped browser encoder through Node.js. Student and teacher queries use the same packed book rows.",
            "docs/MODELS.md and SCOREBOARD.md, query results."),
        },
        {
          type: "image", title: "Nearby points suggest similar books",
          image: "assets/app/taste-map.png", alt: "Neighbouring book points beside a cluster label on the taste map.",
          side: ["Choose a cluster label.", "Open a point beside it.", "Look for the connection in the description."],
          caption: takeaway("The map gives Mira a place to start browsing."),
          notes: notes("Open a book near a label and read a line from its description. What subject would you expect at a neighbouring point?",
            "The browser loads coordinates and labels on demand. Projecting vectors onto a plane changes distances. The nearest point on screen can differ from the highest scoring work."),
        },
        {
          type: "compare", title: "Shared reading can teach a text encoder",
          left: { heading: "Base encoder", items: [
            "Starts with existing text weights.",
            "Open recall {{sb:open.base.cold_recall@50}}",
            "Goodreads recall {{sb:goodreads.base.cold_recall@50}}",
          ] },
          right: { heading: "Fine-tuned encoder", items: [
            "Learns from pairs on training shelves.",
            "Open recall {{sb:open.finetuned.cold_recall@50}}",
            "Goodreads recall {{sb:goodreads.finetuned.cold_recall@50}}",
          ] },
          verdict: takeaway("Compare recall on books whose reading links were held out of training."),
          notes: notes("Readers sometimes choose books whose descriptions sound quite different. Training on pairs helps the shelf model learn such connections.",
            "Each track ships a text encoder trained on a small budget. Base and fine-tuned encoders rank the same candidates within a track. Check the paired recall interval before claiming a gain.",
            "Open base {{run:open.base.cold_recall@50}}, tuned {{run:open.finetuned.cold_recall@50}}. Goodreads base {{run:goodreads.base.cold_recall@50}}, tuned {{run:goodreads.finetuned.cold_recall@50}}."),
        },
      ],
    },
    {
      title: "Build a list",
      slides: [
        {
          type: "steps", title: "Each signal contributes to one score",
          steps: [
            { heading: "Reading links", body: "Add the weighted links from books in Mira's profile." },
            { heading: "Text match", body: "Compare the candidate's vector with her shelf vector." },
            { heading: "Popularity", body: "Count ratings, reading records and list entries." },
          ],
          caption: takeaway("Standardise each component, multiply by its weight and add the results."),
          notes: notes("A book can have a strong link to Persuasion and a weaker text match. Both can count toward its first score.",
            "Validation selects binary or rating weights for the profile. Binary mode gives qualifying entries equal weight. Rating mode uses rating strength. The popularity component uses the logarithm of one plus the count. Hidden gems re-ranks unseen candidates after this base score."),
        },
        {
          type: "flow", title: "A reason names a book that helped", cols: 3, rows: 3,
          nodes: [
            { id: "jane", label: "Jane Eyre", col: 0, row: 0 },
            { id: "persuasion", label: "Persuasion", col: 0, row: 2 },
            { id: "emma", label: "Emma", sub: "Example candidate", col: 1, row: 1 },
            { id: "reason", label: "Shown reason", sub: "Persuasion helped", col: 2, row: 1, tone: "highlight" },
          ],
          edges: [{ from: "jane", to: "emma" }, { from: "persuasion", to: "emma" }, { from: "emma", to: "reason" }],
          caption: takeaway("Mira can follow a recommendation back to her own shelf."),
          notes: notes("Suppose Jane Eyre and Persuasion both help Emma reach the list. In this fictional example the reason names Persuasion.",
            "Emma is a candidate outside the example shelf. For a real pick, trace the named book to its contribution through reading links or text similarity."),
        },
        {
          type: "chart", title: "Gems and variety change different things",
          chart: { kind: "line", categories: ["Low", "Middle", "High"], unit: "Open track, control setting",
            series: [
              { name: "Gems: tail share", values: [
                Number("{{sb:open.gems.low.tail}}"), Number("{{sb:open.gems.mid.tail}}"), Number("{{sb:open.gems.high.tail}}"),
              ] },
              { name: "Variety: diversity", values: [
                Number("{{sb:open.variety.low.diversity}}"), Number("{{sb:open.variety.mid.diversity}}"), Number("{{sb:open.variety.high.diversity}}"),
              ] },
            ] },
          caption: takeaway("Hidden gems re-ranks the best 200 unseen works. The measured result meets M3."),
          notes: notes("Mira can ask for less popular books about subjects she likes. She can also increase variety to see books that differ from each other.",
            "Hidden gems adjusts the Familiar score across a wider pool. It scales centred log popularity by the pool's score range and popularity spread. Validation calibrates the strength. Each sweep holds the other control fixed. Tail share and diversity have different units.",
            "Gems {{run:open.gems.low.tail}}, {{run:open.gems.mid.tail}}, {{run:open.gems.high.tail}}. Variety {{run:open.variety.low.diversity}}, {{run:open.variety.mid.diversity}}, {{run:open.variety.high.diversity}}."),
        },
      ],
    },
    {
      title: "Learn from a click",
      slides: [
        {
          type: "steps", title: "A thumb adjusts the next pick",
          steps: [
            { heading: "Vote", body: "Mira gives a pick a thumb up or down." },
            { heading: "Adjust", body: "Learn a correction for books with similar features." },
            { heading: "Explore", body: "An uncertain book can get a turn." },
          ],
          caption: takeaway("The shelf still counts after Mira votes."),
          notes: notes("Mira can turn down a science pick today. The session can change the order of related books while keeping her shelf as the starting point.",
            "The bandit learns a correction from item features and feedback. Greedy uses the current estimate. Thompson sampling draws plausible weights. Both add the correction to a fixed offset from the starting score."),
        },
        {
          type: "chart", title: "Hidden likes put exploration to the test",
          chart: { kind: "bar", categories: ["No update", "Greedy", "Thompson"],
            unit: "Simulated hit rate at checkpoint",
            series: [
              { name: "Open", values: [
                Number("{{sb:open.m5.static}}"), Number("{{sb:open.m5.greedy}}"), Number("{{sb:open.m5.thompson}}"),
              ] },
              { name: "Goodreads", values: [
                Number("{{sb:goodreads.m5.static}}"), Number("{{sb:goodreads.m5.greedy}}"), Number("{{sb:goodreads.m5.thompson}}"),
              ] },
            ] },
          caption: takeaway("Compare the policies within each track, including greedy."),
          notes: notes("The simulator counts a hit when a pick appears among the reader's hidden likes. Compare the bars within each track.",
            "All policies use the same feedback rule and checkpoint. The test asks whether sampling reaches the static hit rate. A hit measures recovery of a recorded like.",
            `Scoreboard finding: {{sb:m5.finding}}\nOpen {{run:open.m5}}. Goodreads {{run:goodreads.m5}}.`),
        },
      ],
    },
    {
      title: "Keep the shelf local",
      slides: [
        {
          type: "timeline", title: "The browser loads files as needed",
          phases: [
            { label: "Page", when: "On arrival", items: ["Draw the page."] },
            { label: "Search", when: "On demand", items: ["Index popular titles first."] },
            { label: "Picks", when: "After import", items: ["Load short vectors.", "Load full model parts."] },
            { label: "Mood", when: "On free text", items: ["Load the q4 encoder.", "Score mood vectors."] },
          ],
          extras: foot("Mira gets a complete first list while the full shelf model loads."),
          notes: notes("Mira can see the page before it downloads a model. Importing a shelf starts a recommendation. Typing a phrase starts mood search.",
            "Short vectors and popularity produce the first shelf list. The scorer loads full vectors, scales and neighbour rows, then replaces the list together. Both tracks use the same separate mood space."),
        },
        {
          type: "chips", title: "What stays on Mira's device?",
          chips: [
            { label: "Shelves", tone: "ok", text: "Store Want to read, Currently reading, Read and ratings locally." },
            { label: "Export", tone: "ok", text: "Download My shelves as a Goodreads CSV." },
            { label: "Search", tone: "ok", text: "Keep mood text, filters and votes in the browser." },
          ],
          callout: { heading: "Share selected picks", body: "The link carries public work keys after #. Anyone with the link can see those books." },
          notes: notes("Mira can move a book between shelves, set or clear a rating and undo her last edit. She chooses which picks to share.",
            "Import drops reviews and private notes. The shared list contains only selected work keys. Browsers omit the fragment from server requests. Optional cover and summary requests send a cover id or article title. No external requests disables both."),
        },
        {
          type: "stats", title: "Both sites face the same clock",
          stats: [
            { big: "{{sb:site.s8.ttfr_ms}}", label: "Pustak first pick", sub: "Milliseconds", tone: "highlight" },
            { big: "{{sb:reference.ttfr_ms}}", label: "Reference first pick", sub: "Milliseconds" },
            { big: "{{sb:site.s8.first_load_kb}}", label: "Pustak first load", sub: "Kilobytes" },
            { big: "{{sb:reference.first_load_kb}}", label: "Reference first load", sub: "Kilobytes" },
          ],
          caption: takeaway("Both sites ran on the same host, with the same script, on the same day."),
          notes: notes("Read the time cards together. Then read the download cards together. A reader might care about the wait, the data used, or both.",
            "The clock stops at the first recommendation. A separate cold-import test uses a fixed library and network preset.",
            "Pustak {{run:site.s8}}. Reference {{run:reference}}."),
        },
      ],
    },
    {
      title: "Test the picks",
      slides: [
        {
          type: "steps", title: "Each model gets the same hidden shelf",
          steps: [
            { heading: "Separate readers", body: "Use different people for training, tuning and testing." },
            { heading: "Hide likes", body: "Give each method the same visible part of a shelf." },
            { heading: "Compare ranks", body: "Check where the hidden books appear among eligible works." },
          ],
          caption: takeaway("Choose settings on validation readers before opening the test shelves."),
          notes: notes("Cover part of a shelf. Give each method the visible books. Uncover the rest after each method returns a list.",
            "Check the split digest. Rank training works and reserved cold works. Mask known books. Goodreads SASRec reads visible events from the split rows in time order. The seeded random fallback on open tests recovery of hidden likes without a time cut.",
            "docs/EVALUATION.md and docs/MODELS.md"),
        },
        {
          type: "table", title: "The ranking comparison pairs each reader",
          columns: ["Track", "Best tuned baseline", "Baseline NDCG", "Hybrid gain [interval]"],
          rows: [
            ["Open", "{{sb:open.best_baseline.name}}", "{{sb:open.best_baseline.ndcg@20}}", "{{sb:open.gain_ci}}"],
            ["Goodreads", "{{sb:goodreads.best_baseline.name}}", "{{sb:goodreads.best_baseline.ndcg@20}}", "{{sb:goodreads.gain_ci}}"],
          ],
          caption: takeaway("The open interval crosses zero. On Goodreads the hybrid is slightly ahead of ials. Its interval also crosses zero."),
          notes: notes("Read one row. The baseline score rewards hits near the top. The last cell gives the change with the hybrid and an interval for that difference.",
            "Average seeds within reader, then resample paired reader differences. SASRec has a Goodreads evaluation. Check M1 for seed coverage. SANSA exceeded memory on Goodreads. Both candidate sets exceeded the EASE limit.",
            "Open comparison {{run:open.gain_ci}}. Goodreads comparison {{run:goodreads.gain_ci}}."),
        },
        {
          type: "statement", title: "The scoreboard records the remaining gaps",
          headline: "Which targets still need evidence?",
          body: "{{sb:not_met_list}}",
          extras: foot("Read the reason beside each deferred target."),
          notes: notes("Read the current list. A result can fall below its threshold, or the measurement can still be pending.",
            "Check failed and deferred target lines. A recorded deferral can allow a successful command. The published test uses a fixed candidate set.",
            "SCOREBOARD.md and docs/EVALUATION.md"),
        },
      ],
    },
    {
      title: "Know the data",
      slides: [
        {
          type: "table", title: "Each source has its own use terms",
          columns: ["Source", "Contribution", "Terms"],
          rows: [
            ["Open Library", "Works and list baskets", "Public-domain dedication requested"],
            ["Wikidata", "Subjects and links", "Public-domain dedication"],
            ["goodbooks ratings", "Ratings and to-read entries", "Attribution, share alike"],
            ["UCSD Book Graph", "Dated reading histories", "Academic use, keep private"],
            ["Standard Ebooks and Project Gutenberg", "Selected reader texts", "US public domain, check edition terms"],
          ],
          caption: takeaway("Check the terms for the text, its edition and its cover."),
          notes: notes("Mira can open an available edition from its book page. Pustak serves the text from its own domain. Outside the US, check local copyright law.",
            "Standard Ebooks editions retain credits, source links, licence, colophon and uncopyright text in the last chapter. Consult the source terms for each edition. Pustak chooses covers from English editions. Cover art retains its own rights.",
            "README.md and docs/DATA.md"),
        },
        {
          type: "compare", title: "Mira can keep her shelf across versions",
          left: { heading: "Open", items: ["goodbooks ratings and Open Library lists", "Shareable interactions under source licences", "Frozen splits for repeating the test"] },
          right: { heading: "Goodreads", items: ["UCSD reading histories", "Source data stays private", "Derived files for research and personal, non-commercial use"] },
          verdict: takeaway("The tracks share work ids and mood vectors. Each has its own shelf model."),
          notes: notes("Mira can switch versions without matching Persuasion again. Different reading histories can change her shelf picks.",
            "Switching versions discards old track model buffers and scores. The UCSD terms for trained weights remain unsettled. The open track avoids the UCSD restriction.",
            "README.md and docs/ARCHITECTURE.md"),
        },
      ],
    },
    {
      title: "Try it",
      slides: [
        {
          type: "image", title: "From a shelf to a book page",
          image: "assets/app/home.png", alt: "Pustak home page offering library import and book selection.",
          side: ["Select Import your library or Pick a few books.", "Filter picks by edition language, year or genre.", "Open a pick and check its reason.", "Open the reader if the book has a text."],
          caption: takeaway(site),
          notes: notes(`Use ${shelf} to try Mira's fictional shelf. Review the matches. Find the shelf book named in a reason, then look for an edition to read.`,
            "Import checks identifiers before title and author. For a reader text, the browser checks the SHA-256 digest. If storage is available, it caches the text for offline rereading."),
        },
        {
          type: "steps", title: "The open release can power your copy",
          steps: [
            { heading: "Try the notebook", body: "Run the quickstart with a sample shelf." },
            { heading: "Train", body: "Fine-tune the shelf encoder and rebuild the work vectors." },
            { heading: "Deploy", body: "Export the files and follow the full repository procedure." },
          ],
          caption: takeaway("The published site serves picks from static model files."),
          notes: notes("Start with the quickstart to see a recommendation. Use the fine-tuning notebook to train the shelf encoder on book pairs.",
            "Export matching model parts and a manifest. Update the model lock, build the site and check it. The README links the manual deployment procedure. Button deployment and free notebook runtime verification are pending."),
        },
      ],
    },
    {
      title: "Close",
      slides: [{
        type: "closing", title: "A shelf book can explain a pick",
        headline: "Choose a book you know and follow its contribution.",
        points: ["Reading links and book text can both help.", "The reason names a book that counted.", "Your library stays on your device."],
        links: [site, "Project README", "Appendix"],
        notes: notes("Choose a surprising recommendation and read the reason. Does the named shelf book make you curious enough to open the pick?",
          "For an evidence question, follow the comparison to its run. For a privacy question, trace the import and scoring steps in the browser."),
      }],
    },
    {
      title: "Appendix", appendix: true,
      slides: [
        {
          type: "table", title: "Each metric answers a different question",
          columns: ["Metric", "Question"],
          rows: [["Recall", "Did hidden likes appear?"], ["NDCG", "How high did hits rank?"], ["Tail share", "How often were picks less popular?"], ["Diversity", "How different were the picks?"]],
          caption: takeaway("A list can recover likes and still repeat the same kind of book."),
          notes: notes("Recall counts hits in the measured part of a list. NDCG gives more credit when a reader finds the hit sooner.",
            "Recall divides hits by the smaller of the cutoff and eligible holdout size. NDCG compares discounted gain with the ideal ordering. Diversity uses pairwise cosine similarity in a fixed reference space.",
            "docs/EVALUATION.md"),
        },
        {
          type: "steps", title: "The split keeps test answers hidden",
          steps: [
            { heading: "Assign readers", body: "Group by history length and assign with a fixed seed." },
            { heading: "Divide histories", body: "Use time where the ordering supports it." },
            { heading: "Reserve works", body: "Remove cold works from training, baskets and visible test shelves." },
          ],
          caption: takeaway("Save the split digest so every comparison uses the same shelves."),
          notes: notes("A cold work has its reading history removed from training. Its words remain available, so the test can ask whether text helps find it.",
            "Cut by time before merging repeats. Goodreads uses update dates with added dates as fallback. Open checks raw row order. If that check fails, disclose that its seeded holdout cannot test prediction across time.",
            "docs/EVALUATION.md"),
        },
        {
          type: "table", title: "The manifest identifies the browser files",
          columns: ["File or part", "Purpose"],
          rows: [["manifest.json", "Version, byte counts and digests"], ["Lookup buckets", "Source id to work id"], ["Catalogue parts", "Titles and display fields"], ["Short vectors and popularity", "First complete list"], ["Vectors, scales and neighbours", "Full shelf scores"], ["q4 encoder and mood vectors", "Phrase search on either track"]],
          caption: takeaway("The browser checks each part against the selected manifest."),
          notes: notes("The manifest works like a packing list. The browser requests what it needs and checks that the contents arrived intact.",
            "Check the digest and byte count. On a mismatch, refresh the manifest and retry. If that fails, keep the last complete list and show the error.",
            "docs/ARCHITECTURE.md"),
        },
        {
          type: "table", title: "Size checks cover parts and totals",
          columns: ["Budget applies to", "Measured build", "What is counted"],
          rows: [
            ["Home code", "{{sb:budget.shell_kib}} KiB", "Compressed page code"],
            ["Fonts", "{{sb:budget.fonts_kib}} KiB", "First-load fonts"],
            ["Build file", "{{sb:budget.file_mib}} MiB", "Largest file"],
            ["Model part", "{{sb:budget.part_mib}} MiB", "Largest model part"],
            ["Whole build", "{{sb:budget.total_bytes}} bytes", "Total size"],
            ["Whole build", "{{sb:budget.files}} files", "File count"],
          ],
          caption: takeaway("Compare the observed build with the limits in the evaluation guide."),
          notes: notes("A build can have small individual files and still be large overall. Check the largest part and the totals.",
            "The build-check run supplies the observations. The evaluation guide sets the limits. The home-code measurement excludes images and has a separate font budget.",
            "Build {{run:site.budget}}. Limits in docs/EVALUATION.md."),
        },
        {
          type: "table", title: "Feedback adds a learned correction",
          columns: ["Policy", "Score used for selection"],
          rows: [["No update", "Starting score"], ["Greedy", "Starting score + estimated correction"], ["Thompson sampling", "Starting score + sampled correction"]],
          caption: takeaway("Feedback changes the correction during the session."),
          notes: notes("A vote tells us something about what Mira wants today. Her shelf still supplies the starting score.",
            "The fixed offset is the standardised starting score. Add x·w, where x describes the item. Greedy uses the estimated weights w. Thompson sampling draws w from the current distribution."),
        },
        {
          type: "table", title: "Model cards carry the use conditions",
          columns: ["Version", "Training evidence", "Release terms"],
          rows: [["Open", "Ratings and list baskets", "Follow the source licences"], ["Goodreads", "UCSD reading histories", "Research and personal, non-commercial use"]],
          caption: takeaway("Open the card for the version you plan to use."),
          notes: notes("The version tells you which reading data went into the model. Its card explains the conditions for using the files.",
            "The manifest names the card and contributing runs. Check the terms for code, source records and derived files separately. Keep UCSD histories and mappings private.",
            "README.md and docs/ARCHITECTURE.md"),
        },
        {
          type: "table", title: "Terms for following a recommendation",
          columns: ["Term", "Meaning"],
          rows: [["Work", "A book across its editions"], ["Profile", "Matched works and feedback"], ["Vector", "An ordered list of numbers"], ["Candidate", "A work eligible for ranking"], ["Fold-in", "Visible part of a test shelf"], ["Holdout", "Hidden likes used for evaluation"], ["Baseline", "A method used for comparison"]],
          caption: takeaway("The model uses the fold-in to find works in the holdout."),
          notes: notes("Mira's edition of Persuasion maps to a work. Once it is in her profile, the site can use it as evidence for another work.",
            "Fold-in can include negative feedback. The eligible holdout contains positives. Mask fold-in works before scoring hits on the ranked list."),
        },
      ],
    },
  ],
};
