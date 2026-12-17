# Data directory

Git tracks only `README.md` and [SOURCES.md](SOURCES.md) in this directory. `data/raw/` holds local source downloads. `data/proc/` holds the catalogue, id maps, interactions and frozen splits built from those downloads. The source record gives the pins, checksums, licences and attribution.

## Rebuild the open data

From the full repository root, run these commands in order.

```sh
uv run pustak fetch ol-works ol-editions ol-authors ol-ratings ol-reading-log ol-lists ol-redirects ol-wikidata goodbooks-10k
uv run pustak catalogue
uv run pustak catalogue --enrich-only
uv run pustak interactions --track open
uv run pustak splits --track open
uv run pustak diagnostics --track open
```

For the exact catalogue and frozen open splits used in a release, use the released tables. The [data guide](../docs/DATA.md) explains how Pustak selects works and divides reader histories.

## Build the Goodreads track

The UCSD Goodreads Book Graph is for academic use only. Read its terms before you download it. If you accept them, run the following command after fetching the open sources and before building the catalogue.

```sh
uv run pustak fetch ucsd-interactions-dated ucsd-books ucsd-book-works ucsd-book-id-map --i-accept-the-ucsd-terms
```

Build and enrich the catalogue with the sources present. Then run the track steps.

```sh
uv run pustak interactions --track goodreads
uv run pustak splits --track goodreads
uv run pustak diagnostics --track goodreads
```

The UCSD downloads, id maps, reader interactions and splits stay local. Pustak never redistributes the UCSD data.

## Released tables

The Hugging Face dataset `pustak-books` contains the shared catalogue, open interactions and splits, and public popularity counts.

<!-- link: hf-dataset -->

The GitHub Release also contains the released data files and their checksums.

<!-- link: github-release -->
