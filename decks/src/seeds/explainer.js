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
  footer: `Pustak  |  ${title}  |  December`,
  sections: [
    {
      title: "Meet Mira",
      slides: [
        {
          type: "title", title, subtitle: "Follow Mira's shelf to a recommendation she can check.",
          byline: "Prashansa Tuladhar", date: "December", extras: spines,
          notes: notes("Mira is a fictional reader looking for something to read tonight. Ask the room what they would want to know before suggesting a book.",
            "The build prepares a public catalogue and model files. Mira brings her own shelf into the story when she opens the site."),
        },
        {
          type: "statement", title: "Five books in, what comes next?",
          headline: "Which part of Mira's shelf would you follow?",
          body: shelf + ".",
          extras: foot("Keep the shelf in view as you listen to each reason."),
          notes: notes("Jane Eyre and Persuasion are classics. Mira read Parijat's Blue Mimosa in English translation. She also reads fantasy and science. Let people choose a starting book and say why.",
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
          notes: notes("Keep the book you chose in mind. We will follow it into a recommendation, open the reason, then ask how often this works for other readers.",
            "Listen for whose shelf is in use. Training readers supply examples, validation readers guide choices and test readers supply the final comparison."),
        },
      ],
    },
    {
      title: "Why readers leave",
      slides: [
        {
          type: "cards", title: "Readers want a reason to stay",
          columns: 2, rows: 2,
          cards: [
            { heading: "Familiar titles", body: "The same bestsellers keep turning up." },
            { heading: "Missing reason", body: "A surprising pick comes with no explanation." },
            { heading: "Private history", body: "Readers worry that someone could sell their library data." },
            { heading: "Account required", body: "A sign-up form blocks the first look." },
          ],
          caption: takeaway("What would make Mira close the page before opening a book?"),
          notes: notes("Invite someone to pick the complaint that matters most to them. Seeing the same bestseller and being asked to hand over a shelf are different reasons to leave.",
            "The landscape review records these concerns. It gives design context. It does not measure their prevalence or establish that a named service sold data.",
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
          notes: notes("Imagine opening the reference page. Seeing its heading is one event. Seeing a book you can choose is another. The time cards measure the wait for that book.",
            "Both sites used the same script and host that day. Elapsed time includes startup, transfer and processing. The measurement does not isolate time spent waking a server.",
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
          notes: notes("Think about Cosmos. A popular science book may turn up because many people read it. A less familiar book might share readers with Cosmos or describe the same subject.",
            "Popularity comes from the selected track. The model also stores links between works and a text vector for each work."),
        },
        {
          type: "table", title: "A row records a reader's shelf",
          columns: ["Reader", "Jane Eyre", "Persuasion", "Blue Mimosa", "The Hobbit", "Cosmos"],
          rows: [["Mira", "Liked", "Liked", "Read", "Liked", "Read"]],
          caption: takeaway("Read across to see what Mira told us about each work."),
          notes: notes("These entries are fictional. Mira liked Persuasion and recorded reading Cosmos. On a larger table a blank cell would mean we have no observation for that reader and book.",
            "Store the observed reader and work pairs. Preserve explicit dislikes in the known part of an evaluation shelf. A missing entry supplies no such feedback."),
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
            "Multiply each link by the weight of its book in the profile. Add those contributions to get the reading-links part of the candidate's score."),
        },
      ],
    },
    {
      title: "Words as numbers",
      slides: [
        {
          type: "flow", title: "Book text becomes a point in space", cols: 3, rows: 1,
          nodes: [
            { id: "words", label: "Book text", sub: "Stars and planets", col: 0, row: 0 },
            { id: "encoder", label: "Text encoder", col: 1, row: 0 },
            { id: "vector", label: "Vector", sub: "List of numbers", col: 2, row: 0 },
          ],
          edges: [{ from: "words", to: "encoder" }, { from: "encoder", to: "vector" }],
          caption: takeaway("Run descriptions through the same encoder to compare their positions."),
          notes: notes("Imagine a sentence about stars and planets in a description of Cosmos. The encoder turns its words into a list of numbers. It does the same for the next description.",
            "The build saves a vector for each work. When the encoder changes, rebuild the vectors so that all the coordinates come from the same model."),
        },
        {
          type: "image", title: "Nearby points suggest similar books",
          image: "assets/app/taste-map.png", alt: "Neighbouring book points beside a cluster label on the taste map.",
          side: ["Choose a cluster label.", "Open a point beside it.", "Look for the connection in the description."],
          caption: takeaway("The map gives Mira a place to start browsing."),
          notes: notes("Open a book near a label and read a line from its description. Ask the room what subject they would expect to find at a neighbouring point.",
            "The browser loads coordinates and labels on demand. Flattening a rich vector space onto a page changes distances, so the nearest point on screen can differ from the highest scoring work."),
        },
        {
          type: "compare", title: "Shared reading can teach a text encoder",
          left: { heading: "Base encoder", items: [
            "Starts with existing text weights.",
            "Open recall {{sb:open.base.cold_recall@50}}",
            "Goodreads recall {{sb:goodreads.base.cold_recall@50}}",
          ] },
          right: { heading: "Fine-tuned encoder", items: [
            "Practises on pairs from training shelves.",
            "Open recall {{sb:open.finetuned.cold_recall@50}}",
            "Goodreads recall {{sb:goodreads.finetuned.cold_recall@50}}",
          ] },
          verdict: takeaway("Compare recall on books whose reading links were held out of training."),
          notes: notes("Readers sometimes choose books whose descriptions sound quite different. Training on those pairs gives the encoder a chance to learn that connection.",
            "A CPU fine-tune completed. A larger GPU run is planned and may supply later weights. The values refer to the evaluated encoders on each track. Both rank the same candidates. Check the paired recall interval before claiming a gain.",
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
            { heading: "Reading links", body: "Add the links from books in Mira's profile." },
            { heading: "Text match", body: "Compare the candidate with her shelf in text space." },
            { heading: "Popularity", body: "Include how often readers choose the candidate." },
          ],
          caption: takeaway("Multiply each part by its chosen weight and add the parts."),
          notes: notes("Think of a book with a strong link to Persuasion and a weaker text match. Both can count toward its place. Moving the gems control changes how much popularity counts.",
            "Validation chooses the hybrid's profile weight mode. Binary mode uses presence. Rating mode uses the reader's rating information. Freeze the choice before testing. Exclude works on the shelf and apply variety when selecting the list."),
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
          notes: notes("Suppose Jane Eyre and Persuasion both help Emma reach the list. In this fictional example the reason names Persuasion. Mira can decide whether that connection interests her.",
            "Emma is a candidate outside the example shelf. For a real pick, inspect the shelf contributions recorded by the scorer. The site uses those contributions to choose the reason."),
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
          caption: takeaway("Read along each line as its control moves from low to high."),
          notes: notes("Mira might want a less familiar title about a subject she already loves. Or she might want a list that ranges from classics to science. Those are different requests.",
            "Each sweep holds the other control fixed. Tail share counts the fraction of less popular picks. Diversity measures separation among picks in a list. The lines have different units.",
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
            { heading: "Adjust", body: "Learn a correction and add it to the fused score." },
            { heading: "Explore", body: "An uncertain book can get a turn." },
          ],
          caption: takeaway("The shelf still counts after Mira votes."),
          notes: notes("Suppose Mira turns down a science pick today. The session can adjust the order of related books while keeping what it learned from the rest of her shelf.",
            "The bandit learns a correction from item features and feedback. Greedy uses the current estimate. Thompson sampling draws plausible weights. Both add the resulting correction to the fused score before choosing."),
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
          notes: notes("The simulator counts a pick as a hit if it appears among the reader's hidden likes. Look for the highest bar within each track. If greedy ties or leads, say so.",
            "All policies use the same feedback rule and checkpoint. The test asks whether sampling reaches the static hit rate. A simulated hit cannot tell us whether someone enjoyed a live recommendation.",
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
            { label: "Picks", when: "After import", items: ["Load short vectors.", "Then load full parts."] },
            { label: "Mood", when: "On free text", items: ["Load the query encoder."] },
          ],
          extras: foot("Mira gets a complete first list while the full model loads."),
          notes: notes("Mira can see the page before it downloads a model. If she imports her shelf, small files produce a first list. If she types a mood, a different file helps the site read her words.",
            "After sending the first list, the scorer requests full vectors, scales and neighbour rows. It replaces the whole list together. Title search can build its index independently."),
        },
        {
          type: "chips", title: "Mira's reading history stays on her device",
          chips: [
            { label: "Library", tone: "ok", text: "The browser reads the selected file." },
            { label: "Search", tone: "ok", text: "Mood text stays in the browser." },
            { label: "Votes", tone: "ok", text: "Feedback changes the local session." },
          ],
          callout: { heading: "Optional book details", body: "Turn on No external requests to block covers and article summaries." },
          notes: notes("Mira can import her books without opening an account. She can export her profile or clear it when she is finished.",
            "Import drops reviews and private notes. The browser keeps the profile in local storage with a memory fallback. Optional cover requests send a cover id. Optional summary requests send the article title."),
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
            "The clock stops at the first recommendation. A separate cold-import test uses a fixed library and network preset. Keep that result separate from this matched comparison.",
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
          notes: notes("Imagine covering part of a shelf with a cloth. Give each method the visible books. Lift the cloth after the methods return their lists.",
            "Check the split digest. Rank training works and reserved cold works, masking known books. The ordered split hides later likes. If the open track uses its seeded random fallback, it tests recovery of hidden likes without a time cut.",
            "docs/EVALUATION.md"),
        },
        {
          type: "table", title: "The ranking comparison pairs each reader",
          columns: ["Track", "Best tuned baseline", "Baseline NDCG", "Hybrid gain [interval]"],
          rows: [
            ["Open", "{{sb:open.best_baseline.name}}", "{{sb:open.best_baseline.ndcg@20}}", "{{sb:open.gain_ci}}"],
            ["Goodreads", "{{sb:goodreads.best_baseline.name}}", "{{sb:goodreads.best_baseline.ndcg@20}}", "{{sb:goodreads.gain_ci}}"],
          ],
          caption: takeaway("A positive lower endpoint supports a gain over the listed baseline on that track."),
          notes: notes("Read one row. The baseline score rewards hits near the top. The last cell shows how much that score changed with the hybrid and a range of plausible differences.",
            "Average seeds within reader, then resample paired reader differences. Use the best eligible tuned baseline on each track. SANSA exceeded memory on Goodreads. Both candidate sets were too large for EASE. SASRec needs a GPU.",
            "Open comparison {{run:open.gain_ci}}. Goodreads comparison {{run:goodreads.gain_ci}}."),
        },
        {
          type: "statement", title: "The scoreboard records the remaining gaps",
          headline: "Which targets still need evidence?",
          body: "{{sb:not_met_list}}",
          extras: foot("Read the reason beside each deferred target."),
          notes: notes("Read the current list aloud. A target may have a result below its threshold or may still be waiting for a measurement. The report explains which applies.",
            "Check the individual target lines for failed and deferred checks. A recorded deferral can allow a successful command. Full-catalogue evaluation is also separate from the fixed-candidate test.",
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
          ],
          caption: takeaway("Check the source licence for the part you plan to share."),
          notes: notes("A book title, its cover and a reader's rating can come from different places. Finding them on the same page does not give them the same licence.",
            "Open Library asserts no new rights. Publisher descriptions and cover art can carry their own rights. Article summaries require attribution and a licence link. The data guide identifies the exact licences.",
            "README.md and docs/DATA.md"),
        },
        {
          type: "compare", title: "Mira can keep her shelf across versions",
          left: { heading: "Open", items: ["goodbooks ratings and Open Library lists", "Shareable interactions under source licences", "Frozen splits for repeating the test"] },
          right: { heading: "Goodreads", items: ["UCSD reading histories", "Source data stays private", "Derived files for research and personal, non-commercial use"] },
          verdict: takeaway("The reading evidence changes while the catalogue work ids stay the same."),
          notes: notes("Mira can switch versions without matching Persuasion again. The books keep their identities. Different reading histories can change the picks.",
            "Switching versions discards old model buffers and scores. The UCSD terms for trained weights remain unsettled. The open track avoids the UCSD restriction.",
            "README.md and docs/ARCHITECTURE.md"),
        },
      ],
    },
    {
      title: "Try it",
      slides: [
        {
          type: "image", title: "Try a shelf and open a reason",
          image: "assets/app/home.png", alt: "Pustak home page offering library import and book selection.",
          side: ["Select Import your library or Pick a few books.", "Review uncertain matches.", "Open a pick and read its reason."],
          caption: takeaway(site),
          notes: notes(`Use ${shelf} to try Mira's fictional shelf. Read a reason aloud and find the named book among the books you entered.`,
            "Import checks identifiers first, then tries title and author. Review any uncertain matches before judging the recommendations. The first and full lists can have different orders."),
        },
        {
          type: "steps", title: "The open release can power your copy",
          steps: [
            { heading: "Try the notebook", body: "Run the quickstart with a sample shelf." },
            { heading: "Train", body: "Use the fine-tuning notebook, then rebuild the work vectors." },
            { heading: "Deploy", body: "Export the files and follow the README deployment steps." },
          ],
          caption: takeaway("The published site can serve picks from static model files."),
          notes: notes("Start with the quickstart to see a recommendation. The fine-tuning notebook is a separate path for changing the text encoder. The README links both.",
            "Export the matching vectors, model parts and manifest. Point the site's model lock at that release, build the site and check it. The README includes a Deploy button and manual instructions."),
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
        notes: notes("Ask someone to choose a surprising recommendation and read the reason. Does the named shelf book make them curious enough to open the pick?",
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
          notes: notes("A cold work has its reading history removed from training. Its words are still available, so the test can ask whether text helps find it.",
            "Cut by time before merging repeats. Goodreads uses update dates with added dates as fallback. Open checks raw row order. If the order check fails, disclose that its seeded holdout cannot test prediction across time.",
            "docs/EVALUATION.md"),
        },
        {
          type: "table", title: "The manifest identifies the browser files",
          columns: ["File or part", "Purpose"],
          rows: [["manifest.json", "Version, byte counts and digests"], ["Lookup buckets", "Source id to work id"], ["Catalogue parts", "Titles and display fields"], ["Short vectors and popularity", "First complete list"], ["Vectors, scales and neighbours", "Full scores"], ["Query encoder", "Mood text to query vector"]],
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
          notes: notes("A build can have small individual files and still be large overall. Read both the largest part and the totals when you check the release.",
            "The build-check run supplies the observations. The evaluation guide sets the limits. The home-code measurement excludes images and has a separate font budget.",
            "Build {{run:site.budget}}. Limits in docs/EVALUATION.md."),
        },
        {
          type: "table", title: "Feedback adds a learned correction",
          columns: ["Policy", "Score used for selection"],
          rows: [["No update", "Fused score"], ["Greedy", "Fused score + estimated correction"], ["Thompson sampling", "Fused score + sampled correction"]],
          caption: takeaway("The uncertain part is the adjustment learned from session feedback."),
          notes: notes("A vote tells us something about what Mira wants today. The shelf still supplies the starting score. Exploration lets the session try a plausible adjustment.",
            "Write the adjusted score as fused score + x·w. The vector x describes the item. Greedy uses the estimated weights w. Thompson sampling draws w from the current distribution before ranking."),
        },
        {
          type: "table", title: "Model cards carry the use conditions",
          columns: ["Version", "Training evidence", "Release terms"],
          rows: [["Open", "Ratings and list baskets", "Follow the source licences"], ["Goodreads", "UCSD reading histories", "Research and personal, non-commercial use"]],
          caption: takeaway("Open the card for the version you plan to use."),
          notes: notes("The name of a version tells you which reading data went into it. Its model card explains the conditions for using those files.",
            "The manifest names the card and contributing runs. Check the terms for the code, source records and derived files separately. Keep UCSD histories and mappings private.",
            "README.md and docs/ARCHITECTURE.md"),
        },
        {
          type: "table", title: "Terms for following a recommendation",
          columns: ["Term", "Meaning"],
          rows: [["Work", "A book across its editions"], ["Profile", "Matched works and feedback"], ["Vector", "An ordered list of numbers"], ["Candidate", "A work eligible for ranking"], ["Fold-in", "Visible part of a test shelf"], ["Holdout", "Hidden likes used for evaluation"], ["Baseline", "A method used for comparison"]],
          caption: takeaway("The model uses the fold-in to find works in the holdout."),
          notes: notes("Take Persuasion as an example. Mira's particular edition maps to a work. Once it is in her profile, the site can use it as evidence for another work.",
            "Fold-in can include negative feedback. The eligible holdout contains positives. Mask fold-in works before scoring hits on the ranked list."),
        },
      ],
    },
  ],
};
