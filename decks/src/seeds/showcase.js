"use strict";

const italic = text => [{ text, italic: true }];
const foot = text => [{ kind: "note", text: italic(text), x: 44, y: 474, w: 868 }];
const notes = (intro, detail, source) =>
  `New to this? ${intro}\n\nFor engineers: ${detail}\n\n${source}`;

module.exports = {
  title: "Pustak in ten minutes",
  footer: "Pustak  |  Pustak in ten minutes  |  December 2026",
  sections: [
    {
      title: "The result",
      slides: [
        {
          type: "title", title: "Pustak", subtitle: "Book picks that stay on your device",
          byline: "Prashansa Tuladhar", date: "December 2026", visual: "layers",
          notes: notes("Mira is fictional. Her shelf holds Jane Eyre, Persuasion, Blue Mimosa, The Hobbit, and Cosmos. She wants a book she can start tonight.",
            "Pustak builds a shared catalogue offline. The deployed site downloads model parts and scores books against the reader's local shelf.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "stats", title: "What does the reader get?",
          stats: [
            { big: "{{sb:goodreads.gain_vs_best_baseline}}", label: "Gain in NDCG", sub: "Goodreads, paired interval {{sb:goodreads.gain_ci}}", tone: "highlight" },
            { big: "{{sb:site.s3a.cold_ms}}", label: "Cold first picks", sub: "Import fixture, ms" },
            { big: "{{sb:site.s8.first_load_kb}}", label: "First load", sub: "Pustak, kB" },
          ],
          caption: italic("Read ranking quality beside the wait and the download."),
          notes: notes("The first card asks how high hidden likes appear. The second times a cold import. The last measures the size of the initial page load.",
            "Gain is the paired test NDCG difference at rank twenty on Goodreads. S3a uses the fixed library and throttled Chromium. First-load size comes from the same-day site comparison.",
            "run: {{run:goodreads.m1}}\nrun: {{run:site.s3a}}\nrun: {{run:site.s8}}"),
        },
        {
          type: "statement", title: "The job", headline: "Give Mira a pick she can check.",
          body: "Use the books she knows. Show a shelf book that helped the pick. Keep her library on her device.",
          extras: foot("A reason points back to the score."),
          notes: notes("If a pick surprises Mira, she can open the reason and see which of her books contributed to it.",
            "The import worker drops reviews and private notes. The scorer works locally. Optional covers send a cover id and optional summaries send an article title. No external requests disables both.", "Source: docs/ARCHITECTURE.md"),
        },
      ],
    },
    {
      title: "Design and evidence",
      slides: [
        {
          type: "compare", title: "Beyond a saved ranking",
          left: { heading: "A common project", items: ["A notebook ends with ranked ids.", "A test score describes a model."] },
          right: { heading: "Pustak", items: ["A reader can import a real shelf.", "Each pick carries a score-based reason.", "The browser runs the released model."] },
          verdict: italic("The released files take the model from a test to a reader's shelf."),
          notes: notes("A ranked list in a notebook helps its author inspect the model. Mira needs a way to bring her own books, check the matches and understand a pick.",
            "The landscape review motivates this comparison. It describes a project pattern. Pustak publishes a runnable site, model files, training path and frozen open splits.", "Source: R5-landscape.md, section 4 and docs/ARCHITECTURE.md"),
        },
        {
          type: "flow", title: "From source books to a pick", cols: 5, rows: 1,
          nodes: [
            { id: "c", label: "Catalogue", sub: "Shared work ids", col: 0, row: 0 },
            { id: "m", label: "Train", sub: "Track data", col: 1, row: 0 },
            { id: "f", label: "Export", sub: "Static parts", col: 2, row: 0 },
            { id: "s", label: "Browser", sub: "Add local shelf", col: 3, row: 0 },
            { id: "p", label: "Picks", sub: "Trace each reason", col: 4, row: 0, tone: "highlight" },
          ],
          edges: [{ from: "c", to: "m" }, { from: "m", to: "f" }, { from: "f", to: "s" }, { from: "s", to: "p" }],
          caption: italic("Public model files meet private shelf data in the browser."),
          notes: notes("Mira's shelf enters at the browser box. The earlier boxes prepare data that many readers can use.",
            "Each exported version has a manifest and hashed parts. The scorer combines reading links, text vectors and the popularity prior. It masks works already in the profile.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "table", title: "Test ranks against tuned baselines",
          columns: ["Track", "Best baseline", "Baseline NDCG", "Hybrid NDCG", "Gain interval"],
          widths: [1, 1.4, 1.1, 1.1, 1.4],
          rows: [
            ["Open", "{{sb:open.best_baseline}}", "{{sb:open.best_baseline.ndcg@20}}", "{{sb:open.pustak-hybrid.ndcg@20}}", "{{sb:open.gain_ci}}"],
            ["Goodreads", "{{sb:goodreads.best_baseline}}", "{{sb:goodreads.best_baseline.ndcg@20}}", "{{sb:goodreads.pustak-hybrid.ndcg@20}}", "{{sb:goodreads.gain_ci}}"],
          ],
          caption: italic("Each comparison uses the same readers and candidates within its track."),
          notes: notes("The test hides books from readers the model did not train on. A hit near the top earns more credit. Compare the methods across one row at a time.",
            "Choose the best listed tuned baseline by test mean NDCG at rank twenty. Pair by reader and bootstrap the gain. A lower bound above zero meets the track's M1 rule.",
            "run: {{run:open.m1}}\nrun: {{run:goodreads.m1}}"),
        },
        {
          type: "chart", title: "What does the gems slider cost?",
          chart: { kind: "line", categories: ["Low", "Middle", "High"], unit: "Open track, gems setting",
            series: [
              { name: "NDCG", values: ["{{sb:open.gems.low.ndcg}}", "{{sb:open.gems.mid.ndcg}}", "{{sb:open.gems.high.ndcg}}"] },
              { name: "Tail share", values: ["{{sb:open.gems.low.tail}}", "{{sb:open.gems.mid.tail}}", "{{sb:open.gems.high.tail}}"] },
            ] },
          caption: italic("Follow the change in rank quality as less popular books enter the list."),
          notes: notes("Mira may want books she sees less often. Follow each line from the low setting to the high setting. One measures ranking quality and the other measures the share of less popular picks.",
            "The gems control changes the popularity weight. Hold the variety setting fixed. M3 checks the tail-share ratio and the relative NDCG loss at the endpoints.", "run: {{run:open.sliders}}"),
        },
        {
          type: "stats", title: "Same host, same day",
          stats: [
            { big: "{{sb:site.s8.ttfr_ms}}", label: "Pustak first pick", sub: "ms", tone: "highlight" },
            { big: "{{sb:reference.ttfr_ms}}", label: "Reference first pick", sub: "ms" },
            { big: "{{sb:site.s8.first_load_kb}}", label: "Pustak first load", sub: "kB" },
            { big: "{{sb:reference.first_load_kb}}", label: "Reference first load", sub: "kB" },
          ],
          caption: italic("Compare like clocks and like downloads."),
          notes: notes("Read the first pair as time and the next pair as size. A short wait and a small first download are separate outcomes.",
            "S8 uses the same script, host and day for both sites. Check both conditions against the reference. Use the run record for the measurement date and configuration.",
            "run: {{run:site.s8}}\nrun: {{run:reference}}"),
        },
      ],
    },
    {
      title: "Use the release",
      slides: [
        {
          type: "cards", title: "Build with the open release", columns: 2, rows: 2,
          cards: [
            { heading: "Data", body: "Use the catalogue, open interactions and frozen splits." },
            { heading: "Weights", body: "Load the open model or train it again." },
            { heading: "Colab", body: "Run the notebook and fine-tune the text encoder." },
            { heading: "Deploy", body: "Use the Deploy button or the README's manual steps." },
          ],
          caption: italic("Choose the open track for a build you can share under its source licences."),
          notes: notes("You can start with the released model and try the notebook later. The README gives the path to a site of your own.",
            "Open list baskets and goodbooks-derived data have different licences. The Goodreads release has additional restrictions, and its raw UCSD data stays local.", "Source: docs/DATA.md and docs/EVALUATION.md"),
        },
        {
          type: "image", title: "Try it on your shelf",
          image: "assets/app/home.png", alt: "Pustak home page with book search and a way to import a shelf.",
          side: ["Open the live site from the project README.", "Find Mira's books or import a library.", "Select a pick and read its reason."],
          caption: italic("Start at / and check a pick against your own shelf."),
          notes: notes("Mira is fictional. To follow her example, use Jane Eyre, Persuasion, Blue Mimosa, The Hobbit, and Cosmos. Review the matches.",
            "The home route is /. The README gives the deployment link. Open the matched works, switch versions, and check that the work ids still identify the same books.", "Source: docs/ARCHITECTURE.md"),
        },
        {
          type: "statement", title: "What can this test tell us?",
          headline: "A hidden read can stand in for interest.",
          body: "The test ranks eligible works. A simulation can count hits. A reader still decides whether the next book is worth reading.",
          extras: foot("Full-catalogue ranking and live reader response remain separate questions."),
          notes: notes("A reader may love a book they have never recorded. The test can only give credit for books in the hidden set.",
            "Evaluation ranks training works plus reserved cold works. It excludes ineligible holdout works. Simulated feedback uses membership in the holdout. Check failed and deferred scoreboard targets before citing results.", "Source: docs/EVALUATION.md and SCOREBOARD.md"),
        },
        {
          type: "closing", title: "Follow one result", headline: "Try the pick, inspect the run, then build your own.",
          points: ["Import a shelf and open a reason.", "Read the test row and its run record.", "Use the open notebook and deploy your copy."],
          links: ["README.md", "SCOREBOARD.md", "docs/ARCHITECTURE.md"],
          notes: notes("Start with the live site link in the README. Choose a book you know and read the reason for a pick.",
            "Use the scoreboard to find the run and split digest. Follow the architecture guide from model training to static export. Use the deployment instructions for the selected version.", "Source: docs/ARCHITECTURE.md"),
        },
      ],
    },
  ],
};
