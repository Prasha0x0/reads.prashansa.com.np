# Pustak in ten minutes

Prashansa Tuladhar | December 2026

## Pustak

**New to this?** Mira is a fictional reader. She has *Jane Eyre*, *Persuasion*, *Blue Mimosa*, *The Hobbit*, and *Cosmos*. She wants to find a new book from her own shelf history.

**For engineers.** The Python build prepares the catalogue, weights and static model parts. The browser loads those parts and scores works against the local profile.

## What does the reader get?

**New to this?** The Goodreads ranking gain is {{sb:goodreads.gain_vs_best_baseline}}. A cold import takes {{sb:site.s3a.cold_ms}} ms to show picks. The first page load uses {{sb:site.s8.first_load_kb}} kB.

**For engineers.** The gain uses paired test readers and has interval {{sb:goodreads.gain_ci}}. The import time uses the fixed cold-cache fixture. The first-load size comes from the reference comparison.

## The job

**New to this?** Mira can see which shelf book helped a pick. She can read the reason before she chooses a book. Her library stays on her device.

**For engineers.** Profile storage and scoring run in the browser. Covers can request an external cover id. Book summaries can request an article title. The external request control disables both.

## Beyond a saved ranking

**New to this?** A notebook can show its author a list of books. The released site lets Mira bring her shelf, review the matches and read the reasons.

**For engineers.** The release connects the offline test to a browser scorer. The open track supplies training data, frozen splits and weights. Use the landscape review for the scope of the comparison.

## From source books to a pick

**New to this?** The catalogue gives a book an id. The build prepares reading links and book text for use on the site. Mira adds her own shelf in the browser.

**For engineers.** Export a manifest and hashed parts for each model version. The scorer combines collaborative links, text vectors and popularity. It masks works already in the profile.

## Test ranks against tuned baselines

**New to this?** Each method sees the same part of a test reader's shelf. A hidden like earns more credit if it appears near the top. Compare methods within each row.

**For engineers.** Use the best listed tuned baseline on the same split. Pair each reader's hybrid and baseline scores. Check the lower limit of the interval for the difference.

## What does the gems slider cost?

**New to this?** The gems control helps Mira look beyond popular books. Follow each line from low to high. Compare the change in rank quality with the change in the share of less popular books.

**For engineers.** The chart uses open-track slider runs. Keep variety fixed during the gems sweep. The acceptance test uses the tail-share ratio and relative NDCG loss at the endpoints.

## Same host, same day

**New to this?** Compare the wait for a pick on each site. Then compare the size of each first load. Use milliseconds for time and kilobytes for size.

**For engineers.** Use the matched host, script and date. The reference time is {{sb:reference.ttfr_ms}} ms. Pustak takes {{sb:site.s8.ttfr_ms}} ms on that test. The reference first load is {{sb:reference.first_load_kb}} kB.

## Build with the open release

**New to this?** Download the open data and weights. Use the notebook to try training. The README gives the steps to publish a copy.

**For engineers.** Check the licence for each source. Open Library baskets and goodbooks-derived files have different release terms. The Goodreads version has additional limits on use. Its UCSD source data stays local.

## Try it on your shelf

**New to this?** Use the live site link in the project README. Import a library or find Mira's books by title. Open a pick and read its reason.

**For engineers.** Open the home route `/`. Check uncertain matches before scoring. Switch versions and verify that the work ids still identify the books in the profile.

## What can this test tell us?

**New to this?** A hidden read gives the test an answer it can check. A reader may also like a book that never appeared on their shelf.

**For engineers.** The candidate set includes training works and reserved cold works. The simulator treats a holdout hit as positive feedback. Full-catalogue ranking and live reader response need separate tests.

## Follow one result

**New to this?** Start with the site in the README. Try a shelf, choose a pick and see which book helped it appear.

**For engineers.** Find the result in `SCOREBOARD.md`. Check the run id, split digest and settings. Follow `docs/ARCHITECTURE.md` to repeat the open build and export the site.
