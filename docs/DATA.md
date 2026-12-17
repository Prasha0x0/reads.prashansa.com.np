# Data

The catalogue unit is an Open Library work. Editions of a work share one catalogue id. Both model versions use the same ids, descriptions, authors and subjects. See the [source record](../data/SOURCES.md) for source pins and checksums.

## Sources and licences

| Source | Use | Rights |
| --- | --- | --- |
| Open Library works, editions, authors and redirects | Work records, descriptions, identifiers and cover ids | The Internet Archive asserts no new rights over the data. It asks contributors to dedicate contributions under CC0. Some descriptions may come from publishers. |
| Open Library ratings, reading log and lists | Counts per work and training baskets without list owner names | Same Open Library terms. |
| Wikidata | Genres, series, awards, languages, identifiers and Wikipedia titles | CC0. |
| goodbooks-10k | Ratings, to-read entries, book ids and tags | CC BY-SA 4.0. |
| UCSD Goodreads Book Graph | Dated interactions and local book matching | Academic use only. The authors ask users not to redistribute the data. |
| Open Library Covers | On-demand cover by id | Covers belong to publishers and artists. Pustak links to the images. |
| Wikipedia | On-demand book page summary | CC BY-SA 4.0. Show the article and licence links with the summary. |

## Versions and release terms

`open` uses goodbooks-10k and Open Library list baskets. The `pustak-books` release has three configurations. `catalogue` uses CC0 for the compilation, subject to the source rights above. In `open-interactions`, goodbooks-derived files use CC BY-SA 4.0 and list baskets use CC0. `popularity` contains CC0 counts from Open Library ratings and reading logs. The release includes the frozen open splits. The code uses MIT.

`goodreads` learns from the UCSD Goodreads Book Graph and includes UCSD read counts in its popularity prior. UCSD data stays local. Pustak releases the weights and derived model files for research and personal, non-commercial use. Whether the dataset terms cover trained weights remains unsettled. For use without the UCSD restriction, choose `open`. Cite Wan and McAuley (RecSys 2018) and Wan et al. (ACL 2019).

## Catalogue selection

Resolve source books by ISBN-13, Goodreads id, Wikidata link, then normalized title and author. Follow redirects and require a match to an existing work. Keep UCSD id maps local. Only Open Library, Wikidata and goodbooks-10k supply Goodreads ids to the shared catalogue.

Select up to 110% of the target before merging duplicates. Keep this priority order.

1. Include all mapped goodbooks works. Stop with an error if they alone exceed the target. For a missing title, use goodbooks `original_title`, then `title`.
2. Include up to 5,000 works with a description or cover that match `nep`, `hin`, `san`, `mai`, `new` or the subject `nepal`.
3. Fill remaining places by the sum of rank percentiles for mapped UCSD interaction counts, Open Library list appearances, and combined Open Library ratings and reading-log counts.

Merge works only when both the full title and the first author's redirected key match. Include the subtitle and series part. Apply Unicode NFKC, lowercase the title and collapse spaces. Apply the same merge to source maps, list entries and lookup tables. Cut to the target in tier and rank order. Count unmatched rows and interactions outside the catalogue.

<!-- number: catalogue works from SCOREBOARD.md -->
<!-- number: mapped goodbooks works from SCOREBOARD.md -->
<!-- number: South Asian shelf works selected from SCOREBOARD.md -->
<!-- number: popularity-ranked works selected from SCOREBOARD.md -->
<!-- number: duplicate works merged from SCOREBOARD.md -->
<!-- number: unmatched goodbooks rows from SCOREBOARD.md -->
<!-- number: unmatched UCSD rows from SCOREBOARD.md -->
<!-- number: UCSD interactions outside catalogue from SCOREBOARD.md -->

## Split protocol

The pinned goodbooks ratings file passes the global time order check. The check counts consecutive blocks of one reader in the raw file before filtering. Use row position as time. To-read entries have no time and count as early.

<!-- number: goodbooks raw ratings user runs per user from SCOREBOARD.md -->

For UCSD, keep the latest update per reader and source book. Use `date_updated`, then `date_added`. Drop rows without a usable date.

<!-- number: UCSD rows without a usable date from SCOREBOARD.md -->

Group readers by history length. Assign them to training, validation and test in an 80/10/10 split with a fixed seed. Set one cut per track at the 90th percentile of timed rows. The allowed range is the 85th to 95th percentile.

Cut before merging repeated reader-work pairs. Within each side, prefer a rating over a to-read entry, then keep the latest. Train on early rows from training readers. Map list editions to works and use baskets only in open training, with weight 4.0.

For evaluation, keep early rows, including negatives, as fold-in. Hold out later positives absent from fold-in. A positive is a rating of at least four or an unrated read entry. Exclude unfinished entries from positives. If the open order check fails, train on full training histories and hold out a seeded random fifth of each evaluation reader's positives.

Select 2% of observed works uniformly with a fixed seed. Remove them from training, baskets and fold-in. Rank training works plus these cold works. Mask fold-in and drop ineligible holdout works. Require five fold-in works and one eligible holdout work. Freeze split hashes in `config/splits.json`. Tune only on validation readers.

<!-- number: split reader counts by track and group from SCOREBOARD.md -->
<!-- number: retained and excluded evaluation readers by track from SCOREBOARD.md -->
<!-- number: training baskets from SCOREBOARD.md -->
<!-- number: candidate and cold works by track from SCOREBOARD.md -->

## Attribution and removal

Credit Open Library and Wikidata for book data. Credit Zygmunt Zajac for goodbooks-10k ratings under CC BY-SA 4.0. Credit Open Library for covers and Wikipedia for summaries under CC BY-SA 4.0.

To request removal of a record or description, identify the work and the material in the [Request a removal form](https://github.com/Prasha0x0/reads.prashansa.com.np/issues/new?template=removal.yml).
