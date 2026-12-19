# Pustak data

A catalogue item is an Open Library work. Editions that resolve to the same work share its catalogue ID. Both tracks use the same catalogue. The `open` track has public interaction data and frozen splits. The `goodreads` track has private interaction data and local splits.

## Sources and licences

[`config/sources.toml`](../config/sources.toml) identifies the inputs. The Open Library files use the monthly dump named by `snapshot.open_library`. The goodbooks files use the Git commit named by `sources.goodbooks-10k.commit`. The UCSD entries specify download URLs and require consent. The fetch command records a SHA-256 digest for each download in `data/raw/fetch-log.jsonl`. It checks the archive MD5 digest when the source entry supplies one. See the [source record](../data/SOURCES.md) for the pins, checksums and terms.

| Source | Data used by Pustak | Terms |
| --- | --- | --- |
| Open Library works, editions, authors and redirects | Work and edition keys, author names, titles, descriptions, subjects, languages, identifiers and cover IDs | The Internet Archive asserts no new rights over the data. It asks contributors to dedicate contributions under CC0. Publishers may hold rights to descriptions. |
| Open Library ratings, reading log and lists | Rating and reading-log counts per work, list appearances and training baskets | The same Open Library terms apply. |
| Wikidata | The Open Library snapshot includes Wikidata statements. Catalogue enrichment also looks up items and labels. | CC0. |
| goodbooks-10k | The pinned files include book metadata, ratings, to-read entries, tag tables, the licence and the README. The interaction build reads the ratings and to-read entries. | CC BY-SA 4.0. |
| UCSD Goodreads Book Graph | The configured downloads contain dated interactions, books, work records and a book ID map. The catalogue and interaction builds use the books and dated interactions. | Academic use only. Keep UCSD data on the build hosts. Never commit, upload or publish it. |

The site requests covers from Open Library by cover ID. Publishers and artists hold the image rights. The site can also request a Wikipedia summary. Each summary uses CC BY-SA 4.0 and links to the article and licence.

The public `pustak-books` release includes the catalogue, open interactions, frozen open splits and public popularity counts. The catalogue compilation uses CC0, subject to the source rights above. Goodbooks-derived files use CC BY-SA 4.0. Open Library list baskets and public popularity counts use CC0.

UCSD limits its source data to academic use. Pustak distributes the `goodreads` weights and derived model files for research and personal, non-commercial use. Whether UCSD's terms also apply to those files remains unsettled. See the [UCSD source policy](https://mengtingwan.github.io/data/goodreads.html).

## Stage the Open Library dumps

`pustak catalogue` stages the downloads from `data/raw/` before it selects works. DuckDB reads the compressed, tab-separated files. For works, editions, authors, lists, redirects and Wikidata, it parses the JSON payload and extracts the fields for each table. Ratings and reading-log rows have separate fields for the work, edition, entry and date. Staging keeps the work key, the rating or shelf, and the parsed date.

The stage removes path prefixes from keys and checks the key format for each record type. For an edition, it keeps the first valid work reference. For a list, it keeps the list ID and its work or edition references. It omits the owner's name. The stage skips malformed or ineligible rows and logs the difference between input lines and output rows.

Each table goes into `data/proc/ol/` as a compressed Parquet file. The stage replaces a table after the new file is complete. It reuses existing tables by default. Use `pustak catalogue --force-stage` to read the dumps again. For a different snapshot, start with a fresh processed data directory. The resolver also reuses a separate base index.

## Resolve editions and source books

The resolver follows Open Library redirects before it builds the work index. It follows a bounded chain. If a source has competing destinations, it chooses the smallest destination key in lexical order. If it finds a cycle, it chooses the smallest key in the cycle. A match must point to a work in the staged works table.

The resolver tries these keys in order. It records the first successful method for each source row.

| Key | Match rule |
| --- | --- |
| ISBN | Remove spaces, quotes, hyphens and a leading spreadsheet equals sign. Restore missing leading zeros on eligible short values. Check the checksum and convert a valid ISBN-10 to ISBN-13. Search edition and Wikidata ISBNs. If the input ISBNs point to different works, use the work with the most distinct matching ISBNs. Break a tie by work key. |
| Goodreads book ID | Search the Goodreads book IDs on Open Library editions. Use the first matching ID in source order. For goodbooks, try `goodreads_book_id` before `best_book_id`. |
| Goodreads work ID | Search the Goodreads work IDs that Wikidata links to Open Library works. The match report calls this method `wikidata`. |
| Title and author | Match the normalized title and first author's normalized name together. Accept the pair only if it identifies a unique work. Goodbooks supplies `original_title` when available, then `title`. The UCSD catalogue input has no author name for this step. |

When an indexed ISBN or Goodreads ID belongs to several works, the index gives it to the work with the most distinct editions. The smaller work key wins a tie. The resolver saves source-to-work maps under `data/proc/resolve/` and reports unmatched rows. The shared catalogue takes Goodreads IDs from Open Library, Wikidata and matched goodbooks rows. The UCSD map stays on the hosts.

## Select the catalogue

[`config/catalogue.toml`](../config/catalogue.toml) sets the target size, minimum title length, regional languages, subject terms and priority cap. The catalogue contains 100,000 works. Its regional selection rule flags 4,985 works. The home page selects books separately. It checks the title and first author's name for Devanagari and looks for specified regional subjects.

- **Mapped goodbooks works have first priority.** The build stops if these works alone exceed the target. A mapped work can use its goodbooks title when its Open Library title is empty after cleaning. Other works must meet the minimum title length.
- **Works with regional evidence have next priority.** A work qualifies by language if it has language-tagged editions and at least as many tagged editions contain a configured language as contain none. Each edition counts once. The configured codes are `nep`, `hin`, `san`, `mai` and `new`. A work can also qualify if a subject or subject place contains `nepal`, with case ignored. For priority, the work must also have a positive cover ID on the work or an edition, or a work description that contains text after cleaning. The build gives this priority to the highest-ranked qualifying works up to the cap. A flagged work can also enter through goodbooks or the general ranking.
- **Popularity fills the remaining places.** The build ranks works separately by mapped UCSD interaction count when available, distinct Open Library list appearances, and the sum of Open Library ratings and reading-log entries. Each signal ranks positive counts within its own population and gives tied counts their average rank. A missing signal contributes nothing. The build adds the relative ranks and breaks ties by work key.

The build selects extra works before it merges duplicates. To merge works, it requires the same full title and the same first author key after redirects. The title comparison includes the subtitle, applies Unicode NFKC, converts to lowercase and collapses whitespace. The earlier work in selection order keeps its place. It receives the combined counts, identifiers, languages and South Asian flag. The build updates the source maps and lookup tables. List processing uses the same merge map. The build then cuts the catalogue to the target and writes `data/proc/catalogue.parquet`.

For site covers, `pustak.catalogue.choose_covers()` selects one cover per work. It prefers a positive cover ID from any English-tagged edition. Within each language priority, it prefers the cover that the most distinct editions use. The newest known publication year among those editions breaks a tie. Further ties favour the catalogue cover, then the smaller cover ID. Work and catalogue covers provide fallbacks. The function writes `id`, `cover_id` and `source` to `data/proc/covers-choice.parquet`. A work without a cover has a null `cover_id`. Rebuilding `catalogue.parquet` clears this cache.

`pustak export-site` applies reviewed corrections after selecting the cover and cleaning the English display title. Each table in [`config/display-overrides.toml`](../config/display-overrides.toml) uses an Open Library work key, such as `[OL239940W]`. Set `title_en` for an English display title, `author_en` for a byline, or `cover_id` for a jacket. A positive integer selects that cover. Zero gives the exported row a null cover ID so the site uses its typographic jacket. Include a short `why` note explaining the correction. An unknown field or a work key absent from the catalogue stops the export.

## Enrich works from Wikidata

The staged Wikidata records include Open Library links, ISBNs, Goodreads work IDs, genres, series, awards, languages and English Wikipedia titles. During selection, Pustak joins staged records to selected work keys after redirects. The identifiers also support source matching.

`pustak catalogue --enrich-only` updates the existing catalogue. It looks up items using Open Library work keys and known Goodreads work IDs. It writes Wikidata item IDs, English Wikipedia titles and genre IDs. It uses English labels for genres and for the first series when a label exists. It combines Goodreads work IDs and checks added ISBNs against the work index. Wikidata coverage is 18.1 percent of catalogue works.

For the publication year, enrichment prefers the earliest valid original publication year among mapped goodbooks records. Next it tries the Wikidata year, then the existing Open Library year. The Open Library build uses the work's first publication date when available and otherwise uses the earliest usable edition year. The enrichment run records the source of the final year.

## Build the interaction tracks

### Open

Goodbooks supplies the reader histories. Its ratings sample covers ten thousand popular books and dates from 2017. Each ratings row retains its physical position in `ratings.csv` before any filter or join. A rating gives the work the `read` shelf. A `to_read.csv` entry has no rating or time. The build maps source book IDs to catalogue IDs and drops entries outside the catalogue.

Open Library ratings and reading-log entries supply **counts per work** for catalogue ranking and public popularity. They supply no reader histories to the split. The build follows each list reference through redirects, edition links and catalogue merges. It removes repeated works within a list and keeps lists with multiple distinct catalogue works. Each retained list becomes a training basket with a local basket ID.

### Goodreads

On the build host, Pustak groups the UCSD dated records by source reader and source book. It keeps the record with the latest valid `date_updated`. It uses `date_added` next, then rating and shelf to break ties. The event time is the retained update time, or the added time if the update time is missing. The build uses UTC and drops records without a usable date or a catalogue match.

A read flag or positive rating sets the shelf to `read`. Otherwise, a start date sets it to `current`. The remaining records use `to_read`. Pustak assigns local integer reader IDs and orders events by time with stable tie keys. The downloads, UCSD ID maps, reader events and Goodreads splits stay on the build hosts. Pustak never publishes these data.

## Split readers and works

Pustak uses **strong generalisation**. Each reader belongs to a single group for training, validation or test. The split sorts readers by the number of distinct works in their histories. It groups readers of similar history length, shuffles within each group with a fixed seed and assigns most readers to training. Validation and test each receive the same share of assignment slots. Use validation readers for tuning and test readers for the final evaluation.

**Global time cut.** Each dated split uses a common cut for all readers on that track. The cut comes from the configured upper quantile of timed interaction rows. An event at the cut belongs to the later period. Goodreads uses event time. For `open`, the build first counts consecutive runs of the same reader in the raw ratings file. If runs per reader meet the order-check threshold, the split uses source row position as a time proxy. Undated to-read entries belong to the early period.

The split applies the cut before it combines repeated reader-work pairs. Within each period, a rating takes precedence over a competing unrated to-read entry. The split then keeps the latest remaining entry. Training uses early entries from training readers. For a rated work, the rating supplies its weight. For an unrated work, the shelf supplies its weight.

**Fold-in and holdout.** Fold-in is the history the model can use for an evaluation reader. It includes early entries, including dislikes. SASRec reads this history in time order during evaluation. Holdout contains later positive works absent from that reader's fold-in. A high rating that meets the threshold in [`splits.py`](../src/pustak/splits.py) or an unrated `read` entry qualifies. A `dnf` entry cannot qualify. If the open order check fails, training uses the full histories of training readers. For each evaluation reader, a seeded draw selects holdout works from timed positives and leaves the other entries in fold-in.

**Cold works and candidates.** The split draws a uniform sample without replacement from observed works, including works in open baskets. These are the cold works. It removes them from training histories, training baskets and fold-in. Open list baskets form extra training rows. The candidate set for a track contains all works left in its training matrix plus its sampled cold works. Evaluation masks each reader's fold-in works and drops holdout works outside the candidate set. A reader must retain the minimum fold-in history and an eligible holdout. The split records how many readers and holdout entries each filter removes.

## Audit and freeze the split

`pustak splits` runs the leakage audit before it saves a split. The audit checks the following conditions on the split itself.

- Training readers and evaluation readers must be disjoint. Validation and test readers must also be disjoint.
- For a dated split, stored times must match the number of matrix entries. Training times cover the reader rows. List basket rows have no times. Training and fold-in entries must precede the cut. Holdout entries must be disjoint from the early period.
- Cold works must be absent from training, including basket rows, and from fold-in.
- Every retained holdout work must belong to the track's candidate set.

Any violation stops the command. After a successful audit, the command saves the training, fold-in and holdout matrices, reader IDs, candidate IDs, cold work IDs and split metadata under `data/proc/split-<track>/`. Dated splits also store entry times. The command hashes the file names and contents, records the digest in `config/splits.json` and logs the audit results with the split run.

## Rebuild the data

**To reproduce the published `open` evaluation**, start with the [released tables](../data/README.md#released-tables). Use the released catalogue at `data/proc/catalogue.parquet` and the frozen split at `data/proc/split-open/`. Check the downloaded files against the release checksums. For a SHA-256 checksum list in standard format, run `sha256sum --check FILE` in the download directory. Replace `FILE` with the checksum list. The published `open` split digest begins `ab275a5e`. Use the full `open` digest in the release's `config/splits.json` to identify the split.

**To build a new catalogue from public inputs**, run the commands below from the full repository root. Catalogue selection can use mapped UCSD counts when available. A public-only rebuild can therefore select different works and produce a different `open` split.

```sh
uv run pustak fetch ol-works ol-editions ol-authors ol-redirects ol-ratings ol-reading-log ol-lists ol-wikidata goodbooks-10k
```

For a Goodreads build, read the UCSD terms first. If you accept them, run this command on the build host before catalogue selection. Skip it for a public-only build. The UCSD source filenames have no version pins. Keep the download digests with the build.

```sh
uv run pustak fetch ucsd-interactions-dated ucsd-books ucsd-work-records ucsd-book-works ucsd-book-id-map --i-accept-the-ucsd-terms
```

Build and enrich the shared catalogue. Then build the open interactions, freeze the open split and run diagnostics.

```sh
uv run pustak catalogue
uv run pustak catalogue --enrich-only
uv run pustak interactions --track open
uv run pustak splits --track open
uv run pustak diagnostics --track open
```

On a host with the UCSD inputs, use the same catalogue for the Goodreads track.

```sh
uv run pustak interactions --track goodreads
uv run pustak splits --track goodreads
uv run pustak diagnostics --track goodreads
```

To request removal of a record or description, identify the work and the material in the removal form linked from the [project README](../README.md#data-and-licences).
