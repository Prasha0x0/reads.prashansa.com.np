# Introduction

**How a book finds its reader.** The reader edition repeats each slide with its full text.

## Slide 1: How a book finds its reader

**New to this?** Mira is a fictional reader looking for a book for tonight. Think of what you would ask about her shelf before making a suggestion.

**For engineers.** The build prepares a shared catalogue and model files. The reader's profile enters the computation in the browser.

## Slide 2: Five books in, what comes next?

**New to this?** Mira's shelf holds *Jane Eyre*, *Persuasion*, Parijat's *Blue Mimosa* in English translation, *The Hobbit*, and *Cosmos*. A recommendation could follow any of those interests.

**For engineers.** Match each edition to its catalogue work. Checking the title and author of an uncertain match matters because the matched work supplies evidence for the score.

## Slide 3: Follow a pick from shelf to test

**New to this?** Start with a shelf book. Find a link to another title, see what counted in its score, then ask how often that method finds a reader's hidden likes.

**For engineers.** Training readers supply examples. Validation readers guide model settings. Test readers provide the held-out comparison. Mira's local profile belongs to the live recommendation.

## Slide 4: Readers want a reason to stay

**New to this?** A page of familiar bestsellers gives Mira little to explore. An unexplained pick, a sign-up wall or concern about selling her reading history can also stop her before she opens a book.

**For engineers.** The landscape review documents reported concerns. Use them to identify design needs. Measuring their frequency would require a separate study.

## Slide 5: The wait lasts until a book appears

**New to this?** A heading can appear while a reader is still waiting for a recommendation. The reference took {{sb:reference.ttfr_ms}} ms to show a pick in the matched test.

**For engineers.** Pustak took {{sb:site.s8.ttfr_ms}} ms on the same host and day. The clock includes startup, transfer and processing. It cannot isolate server wake time. Reference run {{run:reference}}. Pustak run {{run:site.s8}}.

## Slide 6: Books can match in different ways

**New to this?** A science title might turn up because many people read it, because its readers also read *Cosmos*, or because its description mentions a related subject.

**For engineers.** The selected track supplies a popularity prior and links between works. Text vectors provide a way to compare works with little reading history.

## Slide 7: A row records a reader's shelf

**New to this?** Read across Mira's row. A cell records what she said about a book. “Liked” gives us more information about taste than “Read.” An empty cell means there is no record.

**For engineers.** Store observed reader and work pairs. Preserve explicit negative feedback in the visible part of the test history.

## Slide 8: Shared readers give book links weight

**New to this?** If people who read *Persuasion* also chose a candidate, that gives the books a link. *Jane Eyre* might link to the same candidate.

**For engineers.** Multiply each shelf book's profile weight by its link to the candidate. Add these contributions to form the reading-links term.

## Slide 9: Book text becomes a point in space

**New to this?** Think of a phrase about *Cosmos*, such as “stars and planets.” An encoder turns its words into a list of numbers. The scorer can compare that list with the one for another book.

**For engineers.** Use vectors from the same encoder. After training changes its weights, rebuild the work vectors before scoring or exporting them.

## Slide 10: Nearby points suggest similar books

**New to this?** Open a point near a cluster label and read the book description. Look for the subject it shares with its neighbours.

**For engineers.** The site loads map coordinates and labels on demand. The projection changes distances, so screen position is an approximation to similarity in the original space.

## Slide 11: Shared reading can teach a text encoder

**New to this?** Books can share readers even when their descriptions sound different. The fine-tune uses pairs from training shelves to teach the encoder that relationship.

**For engineers.** A CPU fine-tune completed. A larger GPU run is planned and may supply replacement weights. Read the results for the evaluated encoders. Open cold recall is {{sb:open.base.cold_recall@50}} for base and {{sb:open.finetuned.cold_recall@50}} for tuned. Goodreads gives {{sb:goodreads.base.cold_recall@50}} and {{sb:goodreads.finetuned.cold_recall@50}}, respectively. Check the lower endpoint of the paired recall difference before claiming improvement.

## Slide 12: Each signal contributes to one score

**New to this?** A candidate can earn weight through shared readers, a text match and popularity. The gems control reduces the contribution from popularity.

**For engineers.** Validation chooses the hybrid's binary or rating profile weight mode. Binary mode uses presence. Rating mode uses rating information. Freeze the selected mode before test scoring, combine the weighted terms, exclude known works and apply the variety control during list selection.

## Slide 13: A reason names a book that helped

**New to this?** Suppose *Jane Eyre* and *Persuasion* both help *Emma* reach Mira's list. In this fictional example the reason names *Persuasion*. Mira can decide whether that connection interests her.

**For engineers.** *Emma* is an example candidate outside the shelf. For a live recommendation, trace the named book to the contribution recorded for that candidate.

## Slide 14: Gems and variety change different things

**New to this?** Mira might want a less familiar title about a subject she knows, or a list that covers several subjects. Gems serves the first request. Variety serves the second.

**For engineers.** Each line is a separate open-track sweep with the other control fixed. Tail share measures exposure to less popular works. Diversity measures separation among picks. Follow each line across its own settings.

## Slide 15: A thumb adjusts the next pick

**New to this?** A thumb down can tell the site that Mira wants something different today. The next pick can change while her shelf still counts.

**For engineers.** The bandit learns a correction from item features and session feedback. Add that correction to the fused score. Greedy uses estimated weights. Thompson sampling draws plausible weights before choosing.

## Slide 16: Hidden likes put exploration to the test

**New to this?** In the simulation a book earns a hit when it appears among the hidden likes. Compare no update, greedy and sampling within each track. Greedy can match or lead an exploring policy.

**For engineers.** All policies use the same checkpoint and feedback rule. The published finding is {{sb:m5.finding}}. A simulated hit measures recovery of a recorded like. Open run {{run:open.m5}}. Goodreads run {{run:goodreads.m5}}.

## Slide 17: The browser loads files as needed

**New to this?** The page opens first. Searching for titles loads an index. Importing a shelf starts scoring. Typing a mood loads the model that reads the query.

**For engineers.** Short vectors and a popularity prior produce a complete first list. The scorer then requests full vectors, scales and neighbour rows. It replaces the list in one operation.

## Slide 18: Mira's reading history stays on her device

**New to this?** The library file, search text and votes stay in the browser. Turn on **No external requests** to disable optional cover and article requests.

**For engineers.** Import drops reviews and private notes. IndexedDB holds the profile and settings, with a memory fallback. A cover request sends a cover id. A summary request sends an article title.

## Slide 19: Both sites face the same clock

**New to this?** Compare the wait in milliseconds, then the first download in kilobytes. These tell a reader how long they waited and how much data the page used.

**For engineers.** Pustak transferred {{sb:site.s8.first_load_kb}} kB on first load. The reference transferred {{sb:reference.first_load_kb}} kB. The matched test used the same script, host and day. The separate cold-import fixture has its own clock and network settings.

## Slide 20: Each model gets the same hidden shelf

**New to this?** Cover part of a reader's shelf. Give each method the same visible books. Lift the cover and check which method placed hidden likes near the top.

**For engineers.** Freeze the validation settings and check the split digest. Rank training works plus reserved cold works, masking visible books. If open uses its seeded random fallback, the result measures recovery of held-out likes without a time cut.

## Slide 21: The ranking comparison pairs each reader

**New to this?** Read across a track's row. The last cell gives the difference between the hybrid and the best eligible tuned baseline, followed by an interval for that difference.

**For engineers.** Average seeds within reader, then resample the paired differences. The reported differences and intervals are {{sb:open.gain_ci}} on open and {{sb:goodreads.gain_ci}} on Goodreads. SANSA exceeded memory on Goodreads. Both tracks skipped EASE because their candidate sets were too large. SASRec needs a GPU.

## Slide 22: The scoreboard records the remaining gaps

**New to this?** The current list of unmet targets is {{sb:not_met_list}}. Read the target line to see whether a measurement missed a goal or evidence is still missing.

**For engineers.** Inspect deferred lines as well as failures. A successful check can include a recorded deferral. Full-catalogue evaluation remains separate from the published candidate-set test.

## Slide 23: Each source has its own use terms

**New to this?** Open Library supplies works and reading lists. Wikidata adds book facts. The goodbooks sample supplies ratings, and the Goodreads track uses academic reading histories.

**For engineers.** Open Library requests a public-domain dedication and asserts no new rights. Wikidata uses a public-domain dedication. The goodbooks source requires attribution and share alike. UCSD restricts use to academic purposes and asks that source data stay private. Check `docs/DATA.md` for exact licences, cover rights and summary terms.

## Slide 24: Mira can keep her shelf across versions

**New to this?** *Persuasion* keeps its catalogue identity when Mira switches versions. Different training histories can change the books that appear next.

**For engineers.** Reuse the profile and lookup tables. Discard the old model buffers and scores. Goodreads derived files are released for research and personal, non-commercial use. Whether the UCSD terms cover trained weights remains unsettled.

## Slide 25: Try a shelf and open a reason

**New to this?** Choose **Import your library** or **Pick a few books**. To try Mira's example, find *Jane Eyre*, *Persuasion*, *Blue Mimosa*, *The Hobbit*, and *Cosmos*. Review the matches and open a reason. [Open Pustak](https://reads.prashansa.com.np)

**For engineers.** Import tries identifiers before title and author. Review uncertain rows. The full-score list replaces the first list, so inspect the reason attached to the result currently displayed.

## Slide 26: The open release can power your copy

**New to this?** Use the README's quickstart notebook to try a sample shelf. The fine-tuning notebook trains on book pairs. The Deploy button and manual instructions give you a route to your own site.

**For engineers.** Rebuild work vectors after changing the encoder. Export matching model parts and a manifest, update the site's model lock, build and check the site. See `docs/DEPLOY.md`.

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

**New to this?** A manifest lists the files in a release. The browser uses it to find and check just the parts it needs for the current action.

**For engineers.** Pin the manifest and version. Verify part length and digest. Refresh the manifest and retry after a mismatch. Keep the last complete list if that retry fails.

## Slide 31: Size checks cover parts and totals

**New to this?** Check the largest file and the whole download separately. A collection of small parts can still add up to a large release.

**For engineers.** The displayed figures are build observations. Compare them with the home-code, font, per-file, model-part, file-count and total-byte limits in `docs/EVALUATION.md`. Images are excluded from the compressed home-code measure. Build run {{run:site.budget}}.

## Slide 32: Feedback adds a learned correction

**New to this?** The shelf supplies the starting score. Votes teach the session how to adjust it. Trying a plausible adjustment can give an uncertain book a turn.

**For engineers.** The adjusted score is `fused score + x·w`, where `x` contains item features. Greedy uses the current weight estimate. Thompson sampling draws weights before scoring. The static policy keeps the fused score.

## Slide 33: Model cards carry the use conditions

**New to this?** Open the card for the version you plan to use. It names the training sources and explains the conditions for using the released files.

**For engineers.** The manifest identifies the card and source runs. Check the terms for code, data and derived files separately. Keep UCSD source histories and mappings private.

## Slide 34: Terms for following a recommendation

**New to this?** A work groups editions of a book. A profile records matched works and feedback. A candidate is a work the model can consider for a pick.

**For engineers.** Fold-in contains the known part of the test shelf, including negative feedback. The holdout contains eligible hidden positives. A baseline uses the same test setup so its results can be compared.
