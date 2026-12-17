# Data

This folder holds only documentation in git. Raw dumps (`data/raw/`) and processed tables (`data/proc/`) are large and stay out of the repository. The released tables are on Hugging Face (link added at release).

- Sources, dump dates, sizes, checksums, licences and attribution: [SOURCES.md](SOURCES.md) (written by `pustak fetch`).
- How the catalogue, the interactions and the splits are built: [../docs/DATA.md](../docs/DATA.md).

To rebuild the data on your own machine:

```sh
uv run pustak fetch ol-works ol-editions ol-authors ol-ratings ol-reading-log ol-lists ol-redirects ol-wikidata goodbooks-10k
uv run pustak catalogue
uv run pustak interactions --track open
uv run pustak splits --track open
```

The `goodreads` track needs the UCSD Goodreads Book Graph. Its authors share it for academic use only and ask that it is not redistributed. The fetch step downloads it only if you accept those terms:

```sh
uv run pustak fetch ucsd-interactions-dated ucsd-books ucsd-book-works ucsd-book-id-map --i-accept-the-ucsd-terms
```
