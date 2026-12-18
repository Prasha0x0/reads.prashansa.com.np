# Introduction

**Pustak in ten minutes.** The reader edition repeats each slide with its full text.

## Slide 1: Pustak keeps book picks on your device

**New to this?** Mira is a fictional reader with *Jane Eyre*, *Persuasion*, *Blue Mimosa*, *The Hobbit*, and *Cosmos*. She can use that shelf to ask for her next book.

**For engineers.** The offline build prepares the catalogue, weights and model parts. The browser combines those public files with the local profile.

## Slide 2: What it takes to get a useful pick

**New to this?** On Goodreads the hybrid's ranking score changed by {{sb:goodreads.gain_vs_best_baseline}}% relative to the best tuned baseline. The fixed cold import took {{sb:site.s3a.cold_ms}} ms to show picks. The first page download was {{sb:site.s8.first_load_kb}} kB.

**For engineers.** The absolute NDCG difference and its paired interval are {{sb:goodreads.gain_ci}}. The cold-import time comes from the throttled fixture. Download size comes from the matched site comparison. Ranking {{run:goodreads.gain_ci}}. Import {{run:site.s3a}}. Download {{run:site.s8}}.

## Slide 3: Mira can check why a book appeared

**New to this?** Mira can open a pick and find the shelf book that helped it appear. She decides whether that connection makes the recommendation worth reading.

**For engineers.** The browser performs import, profile storage and scoring. Optional covers send a cover id. Optional summaries send an article title. The **No external requests** setting disables both.

## Slide 4: A reader can use the measured model

**New to this?** A notebook lets its author inspect a list. The site lets Mira bring her own books, check matches and read a reason for a pick.

**For engineers.** The open release connects training data, frozen evaluation splits and model weights to a browser scorer. The landscape review gives the scope of the notebook comparison.

## Slide 5: The browser combines model and shelf

**New to this?** The build prepares files that any reader can use. Mira adds her own shelf after those files reach her browser.

**For engineers.** Validation selects binary or rating profile weights. The hybrid combines collaborative links, text similarity and popularity. It masks known works. The session bandit adds a learned correction to the fused score as feedback arrives.

## Slide 6: Each track has its own comparison

**New to this?** Each method sees the same part of a test reader's shelf. A hidden like near the top earns more credit. Read across a track's row to see how the hybrid compared.

**For engineers.** The best eligible tuned baselines are {{sb:open.best_baseline.name}} on open and {{sb:goodreads.best_baseline.name}} on Goodreads. Average seeds within reader and bootstrap the paired differences. The gain rule requires a positive lower endpoint. Open comparison {{run:open.gain_ci}}. Goodreads comparison {{run:goodreads.gain_ci}}.

## Slide 7: The gems control changes the mix

**New to this?** Gems reduces the pull of popular titles. Read the change in the share of less popular books, then look at the ranking score over the same settings.

**For engineers.** The chart uses an open-track sweep with variety fixed. Compare the endpoint tail-share ratio and relative NDCG loss. Rank quality and exposure answer different questions.

## Slide 8: Both sites face the same clock

**New to this?** Pustak took {{sb:site.s8.ttfr_ms}} ms to show a pick. The reference took {{sb:reference.ttfr_ms}} ms. Their first downloads were {{sb:site.s8.first_load_kb}} kB and {{sb:reference.first_load_kb}} kB, respectively.

**For engineers.** Both sites used the same host, script and day. The opening cold-import time comes from a separate test with a fixed shelf. Matched runs {{run:site.s8}} and {{run:reference}}.

## Slide 9: The open release can be rebuilt

**New to this?** Use the released weights to get a pick. The quickstart and fine-tuning notebooks are linked from the README, along with the Deploy button and manual deployment steps.

**For engineers.** A CPU fine-tune completed. A larger GPU run is planned and may supply later weights. Use the manifest and matching evaluation runs to identify the release. Follow each open source's licence. UCSD data stays private.

## Slide 10: Your shelf can supply the next reason

**New to this?** Select **Import your library** or **Pick a few books**. Review the matches, choose a recommendation and find the shelf book that contributed. [Open Pustak](https://reads.prashansa.com.np)

**For engineers.** Import checks identifiers before title and author. Switching versions preserves matched work ids and loads different model files.

## Slide 11: The test covers a limited comparison

**New to this?** The test can recognise a hit when a recommended title appears in the hidden shelf. Readers can also enjoy books they have never recorded.

**For engineers.** The candidates include training works and reserved cold works. SANSA exceeded available memory on Goodreads. EASE was skipped on both tracks because their candidate sets were too large. SASRec needs a GPU. Full-catalogue ranking and live reader response need separate tests.

## Slide 12: Follow a pick back to the evidence

**New to this?** Try a book you know and read a reason. The README links the notebooks and the steps for publishing a copy with the open release.

**For engineers.** Look up the result in `SCOREBOARD.md`. Open its contributing run and check the split digest and settings. `docs/ARCHITECTURE.md` follows the build from training to browser scoring.
