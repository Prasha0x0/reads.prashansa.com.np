# Pustak data sources

Both model versions use the same catalogue. The table lists each source in [`config/sources.toml`](../config/sources.toml). The Open Library date identifies a monthly dump. The goodbooks-10k commit identifies the exact revision. For the UCSD files, the configuration gives download URLs without a version or snapshot date.

| Source name | Use in Pustak | Version or snapshot | Source terms |
| --- | --- | --- | --- |
| `ol-works` | Supply work keys, titles, subjects, descriptions and cover IDs for the catalogue. | 2026-11-30 | Open Library |
| `ol-editions` | Match editions to works. Supply ISBNs, languages, dates and other identifiers. | 2026-11-30 | Open Library |
| `ol-authors` | Match author keys to names for display and book matching. | 2026-11-30 | Open Library |
| `ol-ratings` | Count ratings per work for catalogue selection and public popularity counts. | 2026-11-30 | Open Library |
| `ol-reading-log` | Count reading-log entries per work for catalogue selection and public popularity counts. | 2026-11-30 | Open Library |
| `ol-lists` | Count list appearances. Group works from the same list into training baskets for `open`. | 2026-11-30 | Open Library |
| `ol-redirects` | Resolve old keys before matching editions, works and list entries. | 2026-11-30 | Open Library |
| `ol-wikidata` | Match works by identifier. Add book metadata and English Wikipedia article titles. | 2026-11-30 | Wikidata CC0 |
| `goodbooks-10k` | Match books to catalogue works. Build `open` reader histories from ratings and to-read entries. | Git commit `6dd165b555a7b47b2dd36743a425776e641ff50c` | CC BY-SA 4.0 |
| `ucsd-interactions-dated` | Count interactions for catalogue selection. Build dated reader histories for `goodreads`. | `goodreads_interactions_dedup.json.gz`, no version pin | UCSD academic use only |
| `ucsd-books` | Match UCSD book records to catalogue works on the build host. | `goodreads_books.json.gz`, no version pin | UCSD academic use only |
| `ucsd-book-works` | Fetch UCSD work records with the local source files. | `goodreads_book_works.json.gz`, no version pin | UCSD academic use only |
| `ucsd-book-id-map` | Fetch the source book ID map with the local source files. | `book_id_map.csv`, no version pin | UCSD academic use only |

## Licences and terms

The configuration contains no licence URLs. The links below give the source policies and licence texts.

| Source | Licence or terms | Policy or licence URL |
| --- | --- | --- |
| Open Library | The Internet Archive asserts no new rights over the data. It asks contributors to dedicate their contributions under CC0. Publishers may hold rights to descriptions. | <https://openlibrary.org/developers/licensing> |
| Wikidata | CC0 applies to structured data in the dump and to the statements and labels used for catalogue enrichment. | <https://creativecommons.org/publicdomain/zero/1.0/> |
| goodbooks-10k | CC BY-SA 4.0. The pinned source includes the licence. | [Licence at the pinned commit](https://github.com/zygmuntz/goodbooks-10k/blob/6dd165b555a7b47b2dd36743a425776e641ff50c/LICENSE), [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| UCSD Goodreads Book Graph | Academic use only. Read the terms before accepting them at download. Keep the data on the build host. | <https://mengtingwan.github.io/data/goodreads.html> |

## What Pustak distributes

| Version | What the release contains | Terms |
| --- | --- | --- |
| `open` | The shared catalogue, public popularity counts, Open Library list baskets, interactions and frozen splits derived from goodbooks-10k, and the open model files. | The catalogue compilation uses CC0, subject to the rights in each source. Open Library list baskets and public popularity counts use CC0. Files derived from goodbooks-10k use CC BY-SA 4.0. |
| `goodreads` | Model weights trained on the UCSD Goodreads Book Graph and derived model files for use with the shared catalogue. | Pustak releases these model files for research and personal, non-commercial use. Whether the UCSD terms cover trained weights remains unsettled. |

Pustak never redistributes raw UCSD data. The UCSD downloads, ID maps, reader interactions and Goodreads splits stay on the build hosts.

## Download checksums

The fetch command checks each Open Library download against the MD5 digest in the configuration. It records a SHA-256 digest for each download in `data/raw/fetch-log.jsonl`.

| Source name | Configured MD5 |
| --- | --- |
| `ol-works` | `1d4757cb061ec28dc1f62d86b8888246` |
| `ol-editions` | `8f651653d45ebf9b5d6f5eafd7e7d883` |
| `ol-authors` | `1125f6925b41f06ccb794905f249f89b` |
| `ol-ratings` | `c223ae15875d834cb18a7a6df5d57719` |
| `ol-reading-log` | `b3c3a9d7abb533edc84dabdf5ae6c509` |
| `ol-lists` | `ec81c4ad75b0a66502bf92176e7bde23` |
| `ol-redirects` | `effb14f357d781585a801897f12e6b7f` |
| `ol-wikidata` | `62c13cfac507186dbdd6322953926944` |

## Requests from the site

A cover request sends a cover ID to Open Library. The request can follow a redirect to the Internet Archive. Publishers and artists hold the rights to the cover images.

A book page can send an article title to Wikipedia to get a summary. Each summary links to its article and the [CC BY-SA 4.0 licence](https://creativecommons.org/licenses/by-sa/4.0/).

Turn on **No external requests** in the site settings to disable both requests. The site scores books in your browser.
