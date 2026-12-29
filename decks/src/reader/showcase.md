# Introduction

**Pustak in ten minutes.** Find a book, check why it appeared and decide whether to save it or start reading.

## Slide 1: Pustak keeps book picks on your device

**New to this?** Mira is a fictional reader with *Jane Eyre*, *Persuasion*, *Blue Mimosa*, *The Hobbit*, and *Cosmos*. She can use that shelf to ask for her next book.

**For engineers.** The offline build prepares the catalogue, weights and model parts. The browser combines those public files with the local profile.

## Slide 2: What it takes to get a useful pick

**New to this?** On Goodreads the hybrid's ranking score changed by {{sb:goodreads.gain_vs_best_baseline}}% relative to the best tuned baseline. The fixed cold import took {{sb:site.s3a.cold_ms}} ms to show picks. The first page download was {{sb:site.s8.first_load_kb}} kB.

**For engineers.** The absolute NDCG difference and its paired interval are {{sb:goodreads.gain_ci}}. The cold-import time comes from the throttled fixture. Download size comes from the matched site comparison. Ranking {{run:goodreads.gain_ci}}. Import {{run:site.s3a}}. Download {{run:site.s8}}.

## Slide 3: Mira can check why a book appeared

**New to this?** Mira can open a pick and find the shelf book that helped it appear. She decides whether that connection makes the recommendation worth reading.

**For engineers.** The browser performs import, profile storage and scoring. Optional cover requests send a cover id. Optional summaries send an article title. The **No external requests** setting disables both.

## Slide 4: Start with a book or a mood

**New to this?** Choose **Import your library** or **Pick a few books** to start from a shelf. For a mood search, try a phrase such as “stars and planets.” A result can show a subject that fits your words. Filter picks by available edition language, year or genre.

**For engineers.** Shelf models use track-specific book vectors. For mood search, both tracks use the distilled static q4 query encoder and a shared set of mood book vectors. M4 calls the shipped browser encoder through Node.js and compares the student with its teacher on the same packed book rows.

## Slide 5: The browser combines model and shelf

**New to this?** The build prepares files that any reader can use. Mira adds her shelf after those files reach her browser. She can give a thumb up or down to adjust the next picks.

**For engineers.** Validation selects binary or rating profile weights. The hybrid combines shared reading, text similarity and popularity. It excludes known works. The session bandit learns a correction from feedback.

## Slide 6: How well did the test find hidden likes?

**New to this?** Each method sees the same part of a test reader's shelf. A hidden like near the top earns more credit. The open result leaves room for a gain or a loss. On Goodreads the hybrid is slightly ahead of ials. Its interval also crosses zero.

**For engineers.** The best eligible tuned baselines are {{sb:open.best_baseline.name}} on open and {{sb:goodreads.best_baseline.name}} on Goodreads. Average seeds within reader and bootstrap paired differences. The gain rule requires a positive lower endpoint. Open comparison {{run:open.gain_ci}}. Goodreads comparison {{run:goodreads.gain_ci}}.

## Slide 7: Find books that fewer people read

**New to this?** Move toward **Hidden gems** to see more books that fewer readers have picked. Follow the tail-share line to see how the mix changes. The NDCG line shows how well the list finds recorded favourites at each setting.

**For engineers.** Hidden gems re-ranks a wider pool of unseen works with a calibrated popularity term. The open-track sweep holds variety fixed. M3 passes its checks on the endpoint tail-share ratio and relative NDCG loss.

## Slide 8: Both sites face the same clock

**New to this?** Pustak took {{sb:site.s8.ttfr_ms}} ms to show a pick. The reference took {{sb:reference.ttfr_ms}} ms. Their first downloads were {{sb:site.s8.first_load_kb}} kB and {{sb:reference.first_load_kb}} kB, respectively.

**For engineers.** Both sites used the same host, script and day. The opening cold-import time comes from a separate test with a fixed shelf. Matched runs {{run:site.s8}} and {{run:reference}}.

## Slide 9: Keep your own reading shelves

**New to this?** Move books between **Want to read**, **Currently reading** and **Read**. Set or clear a rating, remove a book or undo your last edit. Download your shelves as a Goodreads CSV. To send someone a list, select up to 10 picks and copy the link.

**For engineers.** Shelves, ratings and CSV export stay local. The list link carries only the selected public work keys in the fragment after `#`. The browser omits the fragment from server requests. Anyone with the link can see the selected books.

## Slide 10: Read a classic in your browser

**New to this?** Open a book page and look for the reader. Pustak serves selected Standard Ebooks and Project Gutenberg texts from its own domain. These works are in the US public domain. Outside the US, check local copyright law. [Open Pustak](https://reads.prashansa.com.np)

**For engineers.** The browser checks the text's SHA-256 digest and caches it for offline rereading if storage is available. Standard Ebooks editions retain credits, links, licence, colophon and uncopyright text in the last chapter. Pustak chooses catalogue covers from English editions. The artwork has separate rights.

## Slide 11: What can a hidden shelf tell us?

**New to this?** The test can check whether a pick appears on a reader's hidden shelf. Mira might also enjoy a book she has never recorded. Only she can judge that recommendation.

**For engineers.** The candidates include training works and reserved cold works. On Goodreads, SASRec reads each reader's visible history in time order. M1 records its seed coverage. SANSA exceeded memory on Goodreads. Both candidate sets exceeded the EASE limit. Live reader response needs a separate test.

## Slide 12: Try a book you know

**New to this?** Start with a book or a mood. Read a reason and save a book to **Want to read**. The README links the quickstart, the fine-tuning notebook and the steps for publishing a copy.

**For engineers.** Look up the result in `SCOREBOARD.md` and check its run, split digest and settings. The open release includes training data, weights and frozen splits under their respective terms. The README links the full repository deployment procedure.
