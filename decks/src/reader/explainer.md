# Introduction

**How a book finds its reader.** Follow Mira's shelf from a book she knows to a recommendation she can check.

## Slide 1: How a book finds its reader

**New to this?** Mira is a fictional reader looking for a book for tonight. What would you ask about her shelf before making a suggestion?

**For engineers.** The build prepares a shared catalogue and model files. The reader's profile enters the computation in the browser.

## Slide 2: Five books in, what comes next?

**New to this?** Mira's shelf holds *Jane Eyre*, *Persuasion*, Parijat's *Blue Mimosa* in English translation, *The Hobbit*, and *Cosmos*. A recommendation could follow any of those interests.

**For engineers.** Match each edition to its catalogue work. Check the title and author of an uncertain match. The matched work supplies evidence for the score.

## Slide 3: Follow a pick from shelf to test

**New to this?** Start with a shelf book. Find a link to another title, see what counted in its score, then ask how often the method finds a reader's hidden likes.

**For engineers.** Training readers supply examples. Validation readers guide model settings. Test readers supply the held-out comparison. Mira's local profile belongs to the live recommendation.

## Slide 4: Readers want a reason to stay

**New to this?** A page of familiar bestsellers gives Mira little to explore. An unexplained pick, a sign-up form or concern about selling her reading history can also stop her before she opens a book.

**For engineers.** The landscape review records concerns that readers reported. Measuring their frequency would require a separate study.

## Slide 5: The wait lasts until a book appears

**New to this?** A heading can appear while a reader is still waiting for a recommendation. The reference took 2767 ms to show a pick in the matched test.

**For engineers.** Pustak took 1976 ms on the same host and day. The clock includes startup, transfer and processing. It cannot isolate server wake time. Reference run site-site-reference-20261219T0159-cb4c0e5. Pustak run site-site-measure-20261219T0159-74fc2aa.

## Slide 6: Books can match in different ways

**New to this?** A science title might appear because many people read it, because its readers also read *Cosmos*, or because its description mentions a related subject.

**For engineers.** The selected track supplies a popularity prior and links between works. Text vectors let the scorer compare works with little reading history.

## Slide 7: A row records a reader's shelf

**New to this?** Read across Mira's row. “Liked” tells us more about her taste than “Read.” An empty cell means there is no record for that reader and book.

**For engineers.** Store observed reader and work pairs. Preserve explicit negative feedback in the visible part of the test history.

## Slide 8: Shared readers give book links weight

**New to this?** If readers who chose *Persuasion* also chose a candidate, that gives the books a link. *Jane Eyre* might link to the same candidate.

**For engineers.** Multiply each shelf book's profile weight by its link to the candidate. Add these contributions to form the collaborative score.

## Slide 9: How a mood phrase finds a book

**New to this?** Mira can type “stars and planets” to find books about an interest she discovered in *Cosmos*. A result can show a subject that closely matches her words.

**For engineers.** A topic encoder supplies the book vectors for the shared `mood` space. The distilled static query encoder, `q4`, represents Mira's phrase in that space. The browser pools known token rows, projects and normalises the query, then scores eligible book rows by dot product. M4 calls the exact browser encoder through Node.js. It compares student and teacher queries on English subjects using the same packed book rows.

## Slide 10: Nearby points suggest similar books

**New to this?** Open a point near a cluster label and read the book description. Look for a subject it shares with its neighbours.

**For engineers.** The site loads map coordinates and labels on demand. The projection changes distances. Screen position approximates similarity in the original space.

## Slide 11: Shared reading can teach a text encoder

**New to this?** Books can share readers even when their descriptions sound different. The shelf encoder learns from pairs of books on training shelves.

**For engineers.** Each track ships a text encoder trained on a small budget. Open cold recall is 0.0072 for base and 0.0901 for tuned. Goodreads gives 0.0077 and 0.1188, respectively. Check the lower endpoint of the paired recall difference before claiming improvement.

## Slide 12: Each signal contributes to one score

**New to this?** A candidate can earn its starting score through shared readers, a text match and popularity. Hidden gems then changes the order of unseen books.

**For engineers.** Validation selects binary or rating profile weights. Binary mode gives qualifying entries equal weight. Rating mode uses rating strength. Standardise each candidate score component before taking the weighted sum. A constant component contributes zero. Exclude all works on the shelf.

## Slide 13: A reason names a book that helped

**New to this?** Suppose *Jane Eyre* and *Persuasion* both help *Emma* reach Mira's list. In this fictional example the reason names *Persuasion*. Mira can decide whether that connection interests her.

**For engineers.** *Emma* is an example candidate outside the shelf. For a live recommendation, trace the named book to its recorded contribution through reading links or text similarity.

## Slide 14: Gems and variety change different things

**New to this?** Mira can use Hidden gems to find less popular titles about a subject she likes. She can raise variety to see books that differ from one another.

**For engineers.** Hidden gems re-ranks the top 200 unseen works. It centres standardised log popularity at the pool midrange and scales the penalty by the score range divided by the popularity interquartile range. Validation sets its strength. M3 passes. The chart shows separate open-track sweeps with the other control fixed. Read each line in its own units.

## Slide 15: A thumb adjusts the next pick

**New to this?** A thumb down tells the site that Mira wants something different today. Her next pick can change while her shelf still counts.

**For engineers.** The bandit learns a correction from item features and session feedback. It adds the correction to a fixed offset from the starting score. Greedy uses estimated weights. Thompson sampling draws plausible weights before choosing.

## Slide 16: Hidden likes put exploration to the test

**New to this?** In the simulation a book earns a hit when it appears among the hidden likes. Compare no update, greedy and sampling within each track.

**For engineers.** All policies use the same checkpoint and feedback rule. The published finding is M5 (open): PASS hit@10 thompson 0.347 (required >= none 0.337). M5 (goodreads): PASS hit@10 thompson 0.3265 (required >= none 0.324). A simulated hit measures recovery of a recorded like. Open run bandit-open-bandit-20261218T0928-a624a1d. Goodreads run bandit-goodreads-bandit-20261218T1041-9ac3964.

## Slide 17: The browser loads files as needed

**New to this?** The page opens first. Title search loads an index. Importing a shelf starts scoring. Typing a mood loads the model that reads the phrase.

**For engineers.** Short vectors and popularity produce a complete first list. Full vectors, scales and neighbour rows supply its replacement. Mood search loads the separate q4 encoder and uses the same mood book vectors on both tracks.

## Slide 18: What stays on Mira's device?

**New to this?** In **My shelves**, move books between **Want to read**, **Currently reading** and **Read**. Set or clear a rating, remove a book or undo the last edit. Download your shelves as a Goodreads CSV. To share picks, choose the books for a list and copy its link.

**For engineers.** Shelves, ratings, searches, filters and votes stay in the browser. A shared list puts only selected public work keys after `#`. Anyone with the link can see them. The browser omits the fragment from server requests. **No external requests** disables optional cover and article requests.

## Slide 19: Both sites face the same clock

**New to this?** Compare the wait in milliseconds, then the first download in kilobytes. These tell a reader how long they waited and how much data the page used.

**For engineers.** Pustak transferred 310.8 kB on first load. The reference transferred 1142.3 kB. The matched test used the same script, host and day. The separate cold-import fixture has its own clock and network settings.

## Slide 20: Each model gets the same hidden shelf

**New to this?** Cover part of a reader's shelf. Give each method the visible books. Uncover the rest and check which method placed hidden likes near the top.

**For engineers.** Freeze the validation settings and check the split digest. Rank training works plus reserved cold works and mask visible books. On Goodreads, SASRec reads each reader's visible events from the split rows in time order. If open uses its seeded random fallback, the result measures recovery of hidden likes without a time cut.

## Slide 21: The ranking comparison pairs each reader

**New to this?** Read across one track's row. The last cell gives the difference between the hybrid and the best eligible tuned baseline, followed by an interval for that difference.

**For engineers.** Average seeds within reader and resample paired differences. The differences and intervals are -0.0016 [-0.0058, 0.0025] on open and +0.0012 [-0.0003, 0.0028] on Goodreads. The open interval crosses zero. On Goodreads the hybrid is slightly ahead of ials. Its interval also crosses zero. M1 records SASRec seed coverage. SANSA exceeded memory on Goodreads. Both candidate sets exceeded the EASE limit.

## Slide 22: The scoreboard records the remaining gaps

**New to this?** The current list of unmet targets is M1, R1, R2. Read the target line to see whether the result missed a goal or the measurement is pending.

**For engineers.** Inspect deferred lines as well as failures. A successful check can include a recorded deferral. The published ranking test uses a fixed candidate set.

## Slide 23: Each source has its own use terms

**New to this?** Open Library, Wikidata and the reading datasets supply the catalogue and training evidence. The reader offers selected Standard Ebooks and Project Gutenberg texts from Pustak's own domain. These works are in the US public domain. Outside the US, check local copyright law.

**For engineers.** Keep the source and licence information for each edition. The last chapter of a Standard Ebooks edition retains credits, links, licence, colophon and uncopyright text. Pustak chooses covers from English editions. Publishers and artists retain the rights to their artwork. See `docs/DATA.md` for catalogue and interaction licences.

## Slide 24: Mira can keep her shelf across versions

**New to this?** *Persuasion* keeps its catalogue identity when Mira switches versions. Different training histories can change her shelf picks. She can use the same mood search in either version.

**For engineers.** Both tracks share work ids and mood book vectors. Switching tracks replaces the track model buffers and scores. Goodreads derived files are for research and personal, non-commercial use. Whether the UCSD terms cover trained weights remains unsettled.

## Slide 25: From a shelf to a book page

**New to this?** Select **Import your library** or **Pick a few books**. Review the matches. Filter picks by available edition language, year or genre. Open a book to find the reason. If a reader text is available, open it from that page. [Open Pustak](https://reads.prashansa.com.np)

**For engineers.** Import checks identifiers before title and author. Inspect the reason for the list currently on screen. For a reader text, the browser verifies the SHA-256 digest and caches the text for offline rereading if storage is available.

## Slide 26: The open release can power your copy

**New to this?** The quickstart notebook takes a sample shelf. The fine-tuning notebook trains the shelf encoder on book pairs. The README links both notebooks and the manual deployment steps.

**For engineers.** Rebuild work vectors after changing the shelf encoder. Export matching model parts and a manifest. Update the site's model lock, build and check the site. The full repository procedure is in `docs/DEPLOY.md`. Deploy button and free notebook runtime verification are pending.

## Slide 27: A shelf book can explain a pick

**New to this?** Choose a book you know. Find a pick it helped and read why. Your library stays on your device as you decide whether to open the recommendation.

**For engineers.** Follow a shelf contribution to the score, a quality claim to its run and a privacy claim to the browser's request log.

## Slide 28: Each metric answers a different question

**New to this?** Recall asks whether hidden likes appeared. NDCG gives extra credit to early hits. Tail share describes exposure to less popular books. Diversity describes the mix within a list.

**For engineers.** Recall divides hits by the smaller of cutoff and eligible holdout size. NDCG divides discounted gain by ideal gain. Diversity uses pairwise cosine similarity with fixed reference vectors.

## Slide 29: The split keeps test answers hidden

**New to this?** Test readers belong to a different group from training readers. Cold books also have their reading links removed from training. Their descriptions remain available.

**For engineers.** Apply the time cut before merging repeats. Remove cold works from training, baskets and fold-in. Goodreads uses dated entries. If the open order check fails, use the seeded random holdout and disclose the loss of the time test.

## Slide 30: The manifest identifies the browser files

**New to this?** A manifest lists the files in a release. The browser uses it to find and check the parts it needs for the current action.

**For engineers.** Pin the manifest and version. The mood files identify the q4 encoder and shared book vectors for phrase search. Verify each part's length and digest. Refresh the manifest and retry after a mismatch. Keep the last complete list if the retry fails.

## Slide 31: Size checks cover parts and totals

**New to this?** Check the largest file and the whole download separately. A collection of small parts can still add up to a large release.

**For engineers.** Compare the observations with the home-code, font, per-file, model-part, file-count and total-byte limits in `docs/EVALUATION.md`. The compressed home-code measure excludes images. Build run site-site-check-site-20261219T0128-2c3ed23.

## Slide 32: Feedback adds a learned correction

**New to this?** The shelf supplies the starting score. Votes teach the session how to adjust it. Trying a plausible adjustment can give an uncertain book a turn.

**For engineers.** The adjusted score is `offset + x·w`. The offset is the standardised starting score. The vector `x` contains item features. Greedy uses the current weight estimate. Thompson sampling draws weights before scoring. The static policy keeps the starting order.

## Slide 33: Model cards carry the use conditions

**New to this?** Open the card for the version you plan to use. It names the training sources and explains the conditions for using the released files.

**For engineers.** The manifest identifies the card and source runs. Check the terms for code, data and derived files separately. Keep UCSD source histories and mappings private.

## Slide 34: Terms for following a recommendation

**New to this?** A work groups editions of a book. A profile records matched works and feedback. A candidate is a work the model can consider for a pick.

**For engineers.** Fold-in contains the known part of the test shelf, including negative feedback. The holdout contains eligible hidden positives. A baseline uses the same test setup so its results can be compared.
