# Architecture

The Python package builds a book catalogue, trains models and exports static files. The website reads those files and scores books in the reader's browser. A deployment needs the exported files. All scoring runs in the browser.

```text
Source files -> shared catalogue -> interactions by track -> frozen splits
                      |                                         |
                      |                        train, tune and evaluate
                      |                                         |
                      +-----------> export <--------- model files
                                      |
                              manifest and parts
                                      |
                                static site
                                      |
                              reader's browser
                                      |
Library file -> import Worker -> profile -> scorer Worker -> picks and reasons
                                   |              ^
                               IndexedDB          |
                                  free text -> query Worker
```

## Build pipeline

Run the commands from the project root. Use `uv run` before `pustak` to use the project environment. Repeat track-specific steps for each model version. See the [evaluation procedure](EVALUATION.md#tune-and-measure) for the order of training, tuning and test evaluation.

| Command | What it writes |
| --- | --- |
| `pustak fetch` | Pinned source files in `data/raw/`, a fetch log with checksums, and source records in `data/SOURCES.md`. |
| `pustak catalogue` | The shared work table, source-to-work maps and lookup tables in `data/proc/`. Use `pustak catalogue --enrich-only` to update catalogue metadata from Wikidata. |
| `pustak interactions` | Mapped interactions by track, training baskets from Open Library lists, and the raw ratings order check in `data/proc/order-open.json`. |
| `pustak splits` | Frozen training, fold-in, holdout, candidate and cold-item sets. `config/splits.json` records the split digest for each track. |
| `pustak diagnostics` | A run with data summaries for the selected track. |
| `pustak train-encoder` | Text encoder weights in `artifacts/encoder-<track>/`. Training uses book pairs from training readers or training baskets. |
| `pustak embed` | A vector for each catalogue work in `artifacts/vectors/`. Use `--model base` or `--model finetuned`. |
| `pustak tune` | Trial records, validation scores and the best settings for each model. Tune models that need vectors after `embed`. |
| `pustak evaluate` | Evaluation runs with per-reader scores. For each baseline test, record the tuning run id and the split digest. |
| `pustak hybrid` | Hybrid run records and cached neighbour rows in `artifacts/cf/`. With `--sliders`, it records accuracy, long-tail share and diversity at each control setting. |
| `pustak query` | A small query encoder in `artifacts/query/` and runs that measure query quality. With `--vectors mood`, it uses the shared mood space and stores its PCA projection next to the encoder. |
| `pustak bandit-sim` | The item projection in `artifacts/bandit/` and runs that compare ways to update picks after feedback. |
| `pustak layout` | Map coordinates, cluster ids and labels in `artifacts/map/`. |
| `pustak export-site` | A manifest and hashed file parts in `artifacts/site-models/`. With `--lock-only`, it writes the release lock for the site build. |
| `pustak check-site` | A check of the built site against its file, size and configuration limits. Build `site/dist/` before this step. |
| `pustak scoreboard` | A report from the runs. Use `--check --report SCOREBOARD.md` to write the report and check the acceptance rules. |
| `pustak release` | Release files and checksums for distribution. Use `--dry-run` to list files, sizes and destinations before upload. |

Each data build or measurement has a directory at `measurements/runs/<id>/`. Its `run.json` identifies the run kind, track, model, role and configuration. The record includes seeds, source versions and the split digest when applicable. Metrics and supporting tables belong to the same run. A test evaluation names the tuning run that supplied its settings. The site manifest names the runs behind each exported version.

## One catalogue, two models

`open` learns from goodbooks-10k and Open Library lists. `goodreads` learns from the UCSD Goodreads Book Graph under its use terms. Both models use the same work ids. An imported book keeps its identity when the reader changes models. The browser reuses the profile, lookup tables and search index. It discards the old model buffers and scores. The manifest gives the default version and a model card for each version. See [Data](DATA.md) for the release terms.

Each track ships a text encoder fine-tuned on a small training budget. The training recipe supports the full budget. The hybrid uses the fine-tuned book vectors for text similarity. These vectors also supply the map layout and the session bandit's book features. Mood search uses a separate shared mood space for both versions. See [Mood search](MODELS.md#mood-search).

The hybrid combines neighbour scores, text similarity and popularity. Validation selects the profile weight mode for each track. In `rating` mode, the rating affects how much a shelf book contributes. In `binary` mode, books that meet the collaborative filter's threshold have equal weight.

## From first paint to full picks

- The browser draws the page before it requests model data. After interaction, it reads `/models/manifest.json` with `cache: "no-store"`. It selects a manifest and version for the request. It checks each part against the byte count and full digest in the manifest.
- The import Worker reads the library file. It fetches only the ISBN and Goodreads id buckets and key ranges it needs. It tries the title and author map for rows that still lack a match. It returns matched books and rows for the reader to review. The browser loads the first catalogue part and further parts as needed.
- The scorer Worker starts on demand. It sends the first complete list using the short `vec64` vectors and the selected version's `pop` prior. It then requests full vectors, scales and the neighbour rows for the reader's books.
- The scorer applies the tuned weights and removes books in the profile. The gems control changes the popularity weight. The variety control spreads picks across less similar books. Each shelf-based reason names a book that contributed to the score. The scorer replaces the whole first list at once.
- The search Worker indexes popular titles first and adds the remaining titles in the background. The query Worker loads the shared mood files on the first free-text mood search. It encodes and projects the query, ranks the mood book rows and returns the top books. Without a mood space in the manifest, it loads the version's encoder and sends a vector to the scorer. A book page loads its description on demand.

The home page uses the same starting shelves for both tracks. Each shelf names its selection rule. Each book shows the catalogue fact that qualifies it. The South Asian shelf checks the title and first author's name for Devanagari. A specified regional subject also qualifies a book. The opening places show distinct authors when enough authors qualify. Read the exported `ids` array for the books and order on a particular shelf. See the [shelf file format](ARTIFACTS.md#shared-catalogue-and-lookup-files).

The map loads coordinates and cluster labels on demand. Each label uses a short list of terms from its cluster. The layout drops terms that appear in a majority of clusters so that the labels help readers tell regions apart.

For session feedback, the bandit keeps each book's standardized fused score as a fixed offset. It adds a correction based on the book's projected features. The correction has a zero-mean prior. Feedback updates the correction. The offset stays fixed throughout the session.

The service worker caches the shell and immutable files for offline use. If a digest fails, the browser reloads the manifest and retries. If the retry fails, it shows the error and keeps the last complete list. See [Site file format](ARTIFACTS.md) for the layouts and loading rules.

## Privacy

The import Worker drops reviews and private notes. Profiles and settings stay in IndexedDB, with a memory fallback when storage is blocked. Readers can export or clear their profile. Search text, library files and feedback stay on the device. The site uses no accounts, cookies or analytics.

Optional cover requests send a cover id to Open Library and can follow an Internet Archive redirect. A book page can request a Wikipedia summary by article title. Turn on **No external requests** to disable both.
