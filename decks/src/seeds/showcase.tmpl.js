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
  footer: `Pustak  |  ${title}  |  December`,
  sections: [
    {
      title: "The result",
      slides: [
        {
          type: "title", title: "Pustak keeps book picks on your device",
          subtitle: "Bring a shelf, get a recommendation and see which book helped.",
          byline: "Prashansa Tuladhar", date: "December", visual: "layers",
          notes: notes("Imagine Mira, a fictional reader with Jane Eyre, Persuasion, Blue Mimosa, The Hobbit, and Cosmos. She wants something to read tonight.",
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
          notes: notes("The ranking card tells us where the model put hidden likes. The time card measures the wait after importing a fixed shelf with an empty cache. The size card measures the first page download.",
            "The large percentage is the mean NDCG change relative to the baseline. The caption uses absolute NDCG units. The time comes from the throttled import test. The size comes from the same-day site test.",
            "Ranking {{run:goodreads.gain_ci}}. Import {{run:site.s3a}}. Download {{run:site.s8}}."),
        },
        {
          type: "statement", title: "Mira can check why a book appeared",
          headline: "Show the shelf book that helped the pick.",
          body: "Mira can inspect the reason and decide whether to read the book. Her library stays in her browser.",
          extras: foot("The scorer keeps the contribution that explains the recommendation."),
          notes: notes("Suppose Mira gets an unexpected title. Before she starts it, she can see whether Persuasion, Cosmos or another book on her shelf helped put it there.",
            "Import discards reviews and private notes. The site scores locally. Optional covers send a cover id and optional summaries send an article title. No external requests disables both."),
        },
      ],
    },
    {
      title: "Design and evidence",
      slides: [
        {
          type: "compare", title: "A reader can use the measured model",
          left: { heading: "Notebook result", items: ["An author inspects ranked work ids.", "A test score summarises ranking quality."] },
          right: { heading: "Pustak release", items: ["A reader imports a shelf.", "The browser runs the released model.", "Each pick names a contributing book."] },
          verdict: takeaway("The released files let Mira try the model with books she actually knows."),
          notes: notes("A list in a notebook answers the model author's question. The import and reasons let Mira ask her own question with her own reading history.",
            "This comparison describes a pattern in the landscape review. The open release connects its training data, frozen test splits and weights to the scorer used by the site.",
            "R5-landscape.md, comparison of recommender projects."),
        },
        {
          type: "flow", title: "The browser combines model and shelf", cols: 5, rows: 1,
          nodes: [
            { id: "catalogue", label: "Catalogue", sub: "Shared works", col: 0, row: 0 },
            { id: "train", label: "Train", sub: "Track histories", col: 1, row: 0 },
            { id: "export", label: "Export", sub: "Static files", col: 2, row: 0 },
            { id: "browser", label: "Browser", sub: "Add local shelf", col: 3, row: 0 },
            { id: "pick", label: "Pick", sub: "Trace the reason", col: 4, row: 0, tone: "highlight" },
          ],
          edges: [{ from: "catalogue", to: "train" }, { from: "train", to: "export" }, { from: "export", to: "browser" }, { from: "browser", to: "pick" }],
          caption: takeaway("Mira's shelf enters the calculation after the public files reach her device."),
          notes: notes("Point to the browser box. The files before it can serve many readers. Here the model starts answering a question about Mira.",
            "Validation selects binary or rating weights for the hybrid profile. The scorer fuses reading links, text similarity and popularity, and masks known works. During feedback, the bandit adds a learned correction to the fused score.",
            "docs/ARCHITECTURE.md"),
        },
        {
          type: "table", title: "Each track has its own comparison",
          columns: ["Track", "Best tuned baseline", "Baseline NDCG", "Hybrid gain [interval]"],
          rows: [
            ["Open", "{{sb:open.best_baseline.name}}", "{{sb:open.best_baseline.ndcg@20}}", "{{sb:open.gain_ci}}"],
            ["Goodreads", "{{sb:goodreads.best_baseline.name}}", "{{sb:goodreads.best_baseline.ndcg@20}}", "{{sb:goodreads.gain_ci}}"],
          ],
          caption: takeaway("The interval uses the difference for each test reader on the same candidates."),
          notes: notes("A hidden like earns more credit when it appears early. Read across a row to compare the hybrid with the strongest eligible tuned baseline for those readers.",
            "Freeze settings on validation readers. Select the best listed eligible baseline by mean test NDCG. Average seeds within reader and resample the paired differences. A positive lower endpoint meets the gain rule for that track.",
            "Open {{run:open.gain_ci}}. Goodreads {{run:goodreads.gain_ci}}."),
        },
        {
          type: "chart", title: "The gems control changes the mix",
          chart: { kind: "line", categories: ["Low", "Middle", "High"], unit: "Open track, gems setting",
            series: [
              { name: "NDCG", values: [
                Number("{{sb:open.gems.low.ndcg}}"), Number("{{sb:open.gems.mid.ndcg}}"), Number("{{sb:open.gems.high.ndcg}}"),
              ] },
              { name: "Tail share", values: [
                Number("{{sb:open.gems.low.tail}}"), Number("{{sb:open.gems.mid.tail}}"), Number("{{sb:open.gems.high.tail}}"),
              ] },
            ] },
          caption: takeaway("Read the change in ranking quality alongside the share of less popular books."),
          notes: notes("Mira might like a recommendation that fewer people have seen. Follow the tail-share line across the settings, then see how much the ranking score changes over the same sweep.",
            "Gems reduces the weight of popularity. Hold variety fixed. Compare the endpoint tail shares and relative NDCG loss. A higher tail share alone cannot establish better accuracy.",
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
          notes: notes("Read the wait times together, then the download sizes. A reader on a slow connection may care about both.",
            "The time ends at the first recommendation. First-load bytes measure the initial transfer. The cold-import fixture on the opening results slide has its own clock and network settings.",
            "Pustak {{run:site.s8}}. Reference {{run:reference}}."),
        },
      ],
    },
    {
      title: "Use the release",
      slides: [
        {
          type: "cards", title: "The open release can be rebuilt",
          columns: 2, rows: 2,
          cards: [
            { heading: "Data", body: "Use the shared catalogue, open interactions and frozen splits." },
            { heading: "Weights", body: "Load the released model and its book vectors." },
            { heading: "Notebook", body: "Try a sample shelf or fine-tune the text encoder." },
            { heading: "Deploy", body: "Use the Deploy button or follow the manual steps." },
          ],
          caption: takeaway("Choose the open track to redistribute files under their source licences."),
          notes: notes("Try the quickstart with the released weights. The README also links a fine-tuning notebook for training on pairs of books.",
            "A CPU fine-tune completed. A larger GPU run is planned and may replace those weights. Use the manifest and evaluation runs for the release you choose. UCSD source data stays private."),
        },
        {
          type: "image", title: "Your shelf can supply the next reason",
          image: "assets/app/home.png", alt: "The Pustak home page with controls for importing or choosing books.",
          side: ["Select Import your library or Pick a few books.", "Review the matches.", "Open a recommendation and read its reason."],
          caption: takeaway(site),
          notes: notes("Use Mira's books if you want a shared example. Try Jane Eyre, Persuasion, Blue Mimosa, The Hobbit, and Cosmos. Find the book named in a reason.",
            "Check uncertain matches before scoring. Both tracks share work ids. Switching versions keeps the matched profile and loads the selected model."),
        },
        {
          type: "statement", title: "The test covers a limited comparison",
          headline: "The evidence covers eligible books and baselines that ran.",
          body: "SANSA exceeded memory on Goodreads. Both candidate sets were too large for EASE. SASRec needs a GPU.",
          extras: foot("A hidden read gives the test an answer it can check."),
          notes: notes("A reader may enjoy a new book that never appeared on their recorded shelf. The test can only reward a match to an eligible hidden like.",
            "Rank training works plus reserved cold works. Full-catalogue ranking and live reader response need separate tests. The hardware limits explain gaps in baseline coverage. Check the scoreboard for the status of each target.",
            "docs/EVALUATION.md and SCOREBOARD.md"),
        },
        {
          type: "closing", title: "Follow a pick back to the evidence",
          headline: "Try the shelf, inspect the run, then build your copy.",
          points: ["Open a reason on a recommendation.", "Find the test row and its run record.", "Use the README for the notebook and deployment steps."],
          links: [site, "SCOREBOARD.md", "README.md"],
          notes: notes("Start with a book you know. The site answers why a pick appeared. The scoreboard answers how that version performed on held-out readers.",
            "Open the run behind the result, check its split digest and tuning settings, then follow the open training and deployment instructions in the README."),
        },
      ],
    },
  ],
};
