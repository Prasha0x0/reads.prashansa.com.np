# Architecture

The Python package builds the catalogue, trains models and exports static files. The site uses those files to score books in the reader's browser. Offline evaluation runs on the build host.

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

Library file -> import Worker -> profile -> scorer Worker -> picks and reasons
                                   |
                               IndexedDB

Mood text + profile exclusions -> query Worker -> ranked books and matching subjects
Public work keys in /list/ fragment -> local catalogue lookup -> shared list
Work key in /read/ fragment -> manifest entry -> verified edition -> chapters and credits
```

## Build pipeline

Run the commands from the project root. Use `uv run` before `pustak` to use the project environment. Repeat track-specific steps for each model version. See the [evaluation procedure](EVALUATION.md#tune-and-measure) for the order of training, tuning and test evaluation.

| Command | What it writes |
| --- | --- |
| `pustak fetch` | Pinned source files in `data/raw/`, a fetch log with checksums, and source records in `data/SOURCES.md`. |
| `pustak catalogue` | The shared work table, source-to-work maps and lookup tables in `data/proc/`. `--enrich-only` updates catalogue metadata from Wikidata. |
| `pustak interactions` | Mapped interactions by track, training baskets from Open Library lists, and the raw ratings order check in `data/proc/order-open.json`. |
| `pustak splits` | Frozen training, fold-in, holdout, candidate and cold-item sets. `config/splits.json` records the split digest for each track. |
| `pustak diagnostics` | A run with data summaries for the selected track. |
| `pustak train-encoder` | Text encoder weights in `artifacts/encoder-<track>/`. Training uses book pairs from training readers or training baskets. |
| `pustak embed` | A vector for each catalogue work in `artifacts/vectors/`. Use `--model base` or `--model finetuned`. |
| `pustak tune` | Trial records, validation scores and the best settings for each model. Tune models that need vectors after `embed`. |
| `pustak evaluate` | Per-reader scores. Models receive the split rows. SASRec reads each fold-in history in time order. Each baseline test records its tuning run id and split digest. |
| `pustak hybrid` | Hybrid run records and cached neighbour rows in `artifacts/cf/`. With `--sliders`, it records accuracy, long-tail share and diversity at each control setting. |
| `pustak query --variant q3 --vectors mood --build --eval` | The shared student in `artifacts/query/mood-q3/`, its projection in `pca.npz`, and query evaluation runs. Python calls the site encoder through Node.js. |
| `pustak bandit-sim` | The item projection in `artifacts/bandit/` and runs that compare ways to update picks after feedback. |
| `pustak layout` | Map coordinates, cluster ids and labels in `artifacts/map/`. |
| `pustak export-site` | A manifest and hashed file parts in `artifacts/site-models/`. With `--lock-only`, it writes the release lock for the site build. |
| `pustak check-site` | A check of the built site against its file, size and configuration limits. Build `site/dist/` before this step. |
| `pustak scoreboard` | A report from the runs. Use `--check --report SCOREBOARD.md` to write the report and check the acceptance rules. |
| `pustak numbers` | Publication templates filled with recorded measurements. |
| `pustak charts` | Charts from recorded measurements. |
| `pustak site-measure-import` | A run with site measurements. |
| `pustak release` | Release files and checksums for distribution. Use `--dry-run` to list files, sizes and destinations before upload. |

Each data build or measurement has a directory at `measurements/runs/<id>/`. Its `run.json` identifies the run kind, track, model, role and configuration. The record includes seeds, source versions and the split digest when applicable. Metrics and supporting tables belong to the same run. A test evaluation names the tuning run that supplied its settings. The site manifest names the runs behind each exported version.

The release can also contain reader editions from pinned commits in public Standard Ebooks repositories. The site build downloads the locked release files from GitHub. The deployed site serves the manifest, model parts and edition files under `/models/`.

## One catalogue, two models

`open` learns from goodbooks-10k and Open Library lists. `goodreads` learns from the UCSD Goodreads Book Graph under its use terms. Both models use the same work ids. An imported book keeps its identity when the reader changes models. The browser reuses the profile, lookup tables and search index. It discards the old model buffers and scores. The manifest gives the default version and a model card for each version. See [Data](DATA.md) for the release terms.

Each track ships a text encoder fine-tuned on a small training budget. The training recipe supports the full budget. The hybrid uses the fine-tuned book vectors for text similarity. These vectors also supply the map layout and the session band's book features. Mood search uses a separate static query encoder and one set of PCA-projected int8 book rows for both versions. See [Mood search](MODELS.md#mood-search).

The hybrid combines neighbour scores, text similarity and popularity. Validation selects the profile weight mode for each track. In `rating` mode, the rating affects how much a shelf book contributes. In `binary` mode, books that meet the collaborative filter's threshold have equal weight.

## From first paint to full picks

- The browser draws the home page before it requests model data. After interaction, it reads `/models/manifest.json` with `cache: "no-store"`. It selects a manifest and version for the request. It checks each part against the byte count and full digest in the manifest.
- The import Worker reads the library file. It fetches only the ISBN and Goodreads id buckets and key ranges it needs. It tries the title and author map for rows that still lack a match. It returns matched books and rows for the reader to review. The browser loads the first catalogue part and further parts as needed.
- The scorer Worker starts on demand. It sends the first complete list using the short `vec64` vectors and the selected version's `pop` prior. It then requests full vectors, scales and the neighbour rows for the reader's books.
- The scorer applies the tuned weights and removes books in the profile. The gems control changes the popularity weight. The variety control spreads picks across less similar books. Each shelf-based reason names a book that contributed to the score. The scorer replaces the whole first list at once.
- In **Adjust picks**, `pick-tools.ts` loads catalogue fields when the controls are visible or a filter is active. The browser saves the choices and limits candidates by available edition language, year and genre. Readers can switch between Covers and List.
- The search Worker indexes popular titles first and adds the remaining titles in the background. On the first mood search, `workers/query.ts` loads the shared encoder, projection and row scales. It scores the mood table and the page loads the winning catalogue rows. The Worker compares their subjects with the phrase and returns the closest label when it meets the similarity threshold. If the manifest omits `mood`, the Worker returns a version-specific vector for the scorer.
- A book page loads its description on demand. If a Wikipedia summary repeats the description, the page shows only the summary and its source links. Each neighbour shelf shows distinct works.

The home page uses the same starting shelves for both tracks. Each shelf names its selection rule. Each book shows the catalogue fact that qualifies it. The South Asian shelf checks the title and first author's name for Devanagari. A specified regional subject also qualifies a book. The opening places show distinct authors when enough authors qualify. Read the exported `ids` array for the books and order on a particular shelf. See the [shelf file format](ARTIFACTS.md#shared-catalogue-and-lookup-files).

The map loads coordinates and cluster labels on demand. Each label uses a short list of terms from its cluster. The layout drops terms that appear in a majority of clusters so that the labels help readers tell regions apart.

For session feedback, the bandit keeps each book's standardized fused score as a fixed offset. It adds a correction based on the book's projected features. The correction has a zero-mean prior. Feedback updates the correction. The offset stays fixed throughout the session.

| Page | Modules and data flow |
| --- | --- |
| My shelves (`/shelves/`) | `my-shelves.ts` reads the local profile and loads catalogue rows for missing titles. Readers can move books between Want to read, Currently reading and Read. They can set or clear a rating, remove a book and undo the last edit. `shelves.ts` formats the Goodreads CSV. The browser creates the download. |
| Shared list (`/list/`) | `share-picks.ts` builds a link from up to 10 works the sender selects. `shared-list.ts` reads the public work keys from the fragment. For a valid selection, it loads the manifest, resolves the keys and looks up the catalogue rows. Saving a book changes the recipient's local Want to read shelf. |
| Reader (`/read/`) | `reader.ts` reads the work key from `#w=...`. For a valid key, it requests the manifest and looks up `reader.books[work]`. It reads the edition from its cache or fetches the file under `/models/shared/reader/`. It checks the SHA-256 digest and decodes the edition before showing a chapter. The final chapter includes the source links, credits, licence, colophon and uncopyright text. |

The service worker caches the shell and immutable files for offline use. If a model part fails its digest check, the browser reloads the manifest and retries. If the retry fails, it shows the error and keeps the last complete list. See [Site file format](ARTIFACTS.md) for the layouts and loading rules.

`reader-sw.js` passes edition file requests to the site. The reader maintains its own cache of the manifest and verified editions. If the manifest request fails or returns 503, the reader can use its cached manifest. Once the browser caches the page and edition, the reader can reopen the book offline.

## Privacy

Page requests go to the site with their paths and query strings. The site also serves scripts, styles, fonts, the service worker and the static data files each feature needs. The host can see the paths it serves, including a requested edition file. Chapter changes use the open edition. Local storage holds the chapter, scroll position and text size for each edition.

The import Worker drops reviews and private notes. IndexedDB holds the profile, settings and unmatched entries for review after a reload. If the browser blocks profile storage, the site uses memory. Library files, shelf edits, ratings, filters, searches and feedback stay on the device. Readers can export or clear their profile. The site uses no accounts, cookies or analytics.

Pick links carry the reason in `#why=...`. Shared list fragments contain only the selected public work keys. Anyone with the list link can read the selection. Browsers omit fragments from HTTP requests. A `why` value in a query string reaches the host on the initial request. The book page then moves it into the fragment.

External requests start turned off. When enabled, loading a cover can send its id to Open Library and follow a redirect to the Internet Archive. A book page can request a Wikipedia summary by article title. **No external requests** disables both. Opening a reader edition uses only site files. Following an external link, including an edition or source commit link, opens that destination.
