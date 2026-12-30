<h1 align="center">Pustak</h1>

<p align="center">Find your next book from the books you love.</p>

<p align="center"><a href="https://pustak.prashansa.com.np">Live site</a> · <a href="https://wia.prashansa.com.np">Project hub</a> · <a href="https://prashansa.com.np">Portfolio</a></p>

<p align="center">
  <a href="https://pustak.prashansa.com.np"><img src="https://img.shields.io/badge/site-read%20with%20Pustak-285943" alt="Open the live site"></a>
  <a href="https://colab.research.google.com/github/Prasha0x0/reads.prashansa.com.np/blob/main/notebooks/quickstart.ipynb"><img src="https://colab.research.google.com/assets/colab-badge.svg" alt="Open the quickstart in Colab"></a>
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/Prasha0x0/reads.prashansa.com.np/tree/main/site"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare"></a>
  <a href="https://github.com/Prasha0x0/reads.prashansa.com.np/actions/workflows/ci.yml"><img src="https://github.com/Prasha0x0/reads.prashansa.com.np/actions/workflows/ci.yml/badge.svg" alt="CI workflow status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/code-MIT-lightgrey" alt="MIT licence for the code"></a>
</p>

Button deployment verification is pending. If the copy lacks `package.json` or the site sources, use the [full repository procedure](docs/DEPLOY.md#deploy-from-your-computer).

<p align="center">
  <a href="https://pustak.prashansa.com.np">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.webp">
      <img src="assets/hero-light.webp" alt="Book covers in the picks view, with reasons based on the reader's shelf.">
    </picture>
  </a>
</p>

## What it is

Pustak means “book” in Nepali. It uses your shelf to find books you might like. Move the controls to find hidden gems or to get a wider mix of books. Give a pick a thumbs up or down to change the order during your visit.

- **Private.** Your library, ratings, votes, searches and filters stay in your browser. Pustak serves the pages, catalogue, models and reader files. External covers and summaries stay off until you enable them. See [Privacy](docs/ARCHITECTURE.md#privacy) for the request details.
- **My shelves.** Move books between Want to read, Currently reading and Read. Set or clear a rating, remove a book, or undo your last edit. Download your shelves as a Goodreads CSV.
- **Adjust picks.** Filter by available edition language, year or genre. Switch between Covers and List.
- **Share a list.** Choose up to 10 picks and copy the link. Only their public work keys appear after `#`. Anyone with the link can see your selection. The browser omits the fragment from server requests.
- **Explained.** Shelf picks name books that helped them rank highly. A mood result shows a catalogue subject when it closely matches your words.
- **Read offline.** Open an available public-domain Standard Ebooks edition from its book page. Pustak serves the text from its own release. Your browser checks its SHA-256 digest and caches it for rereading if storage is available.
- **Measured.** The [scoreboard](SCOREBOARD.md) compares models on the same test readers within each track.

## Try it

Open [Pustak](https://pustak.prashansa.com.np) and select **Import your library**. Choose an export from Goodreads, StoryGraph, LibraryThing or Open Library. You can review unmatched entries after a reload if browser storage is available. You can also select **Pick a few books** to start without a file.

Describe a mood to see matching books. Open a book to read about it. If Wikipedia repeats the catalogue description, the page shows the Wikipedia summary once. Each related shelf shows at most one entry per work.

The site starts with `goodreads`. Its entry in the [deployed manifest](https://pustak.prashansa.com.np/models/manifest.json) has `default` set to `true`. Both versions share the starting shelves. Each book shows why it qualifies. For the South Asian shelf, the home page checks the title and first author's name for Devanagari. It also accepts books with specified regional subjects. The [catalogue selection rule](docs/DATA.md#select-the-catalogue) uses different evidence. On the taste map, short labels describe each cluster of books. The map leaves out terms that appear in a majority of clusters.

Try the [quickstart in Colab](https://colab.research.google.com/github/Prasha0x0/reads.prashansa.com.np/blob/main/notebooks/quickstart.ipynb) to get picks from a sample shelf, change the controls and explore the taste map. Free-runtime verification is pending.

## How it works

![Book records and reading histories supply the model files. The browser uses those files and the reader's shelf to rank books.](assets/pipeline.svg)

Pustak combines shared reading patterns, similarity in book text and popularity. Validation selects how each track uses your shelf. The rating mode uses the strength of your ratings. The binary mode gives equal weight to books that meet the model's threshold. Pustak removes books already on your shelf. If your shelf has no positive weight, Pustak usually ranks the remaining books by popularity.

The hidden gems control reduces the weight of popularity. The variety control spreads picks across less similar books. Each book starts with a score based on your shelf. During your visit, Pustak keeps that starting score. Your thumbs up or down changes an adjustment for books with similar features.

Both versions use the same mood search. A static encoder turns your phrase into a vector in your browser. The browser compares it with the mood vectors for books outside your shelf. See the [model description](docs/MODELS.md) for the scores and the [architecture](docs/ARCHITECTURE.md) for how the browser computes them.

## Results

NDCG gives more weight to a withheld book when it appears near the top of the list. Recall at cutoff `k` is `hits / min(k, relevant)`, where `relevant` counts the reader's eligible withheld books. Long-tail share measures how often the model picks books outside the most popular group. Each interval gives the paired difference in NDCG from the best eligible tuned baseline on that track.

The frozen candidate sets contain 94,756 works on `open` and 94,923 on `goodreads`. Both exceed the [EASE limit of 30,000 works](config/acceptance.json). On `open`, SANSA uses a resumable 30-trial search. On `goodreads`, the public records contain no completed SANSA test or peak-memory measurement. The tables give the available test results.

### Open

The best tuned baseline by NDCG is sansa. The hybrid's paired interval crosses zero.

| Model | NDCG@20 | NDCG@20 difference (paired 95% interval) | Recall@50 | Long-tail share@50 |
| --- | ---: | ---: | ---: | ---: |
| toppop | 0.0372 | -0.0460 [-0.0516, -0.0407] | 0.0551 | 0.0000 |
| itemknn | 0.0736 | -0.0096 [-0.0138, -0.0052] | 0.1456 | 0.0038 |
| rp3beta | 0.0768 | -0.0063 [-0.0102, -0.0024] | 0.1495 | 0.0209 |
| ials | 0.0749 | -0.0082 [-0.0130, -0.0037] | 0.1526 | 0.0000 |
| sansa | 0.0831 | +0.0000 [0.0000, 0.0000] | 0.1560 | 0.0004 |
| textknn-base | 0.0037 | -0.0794 [-0.0843, -0.0747] | 0.0080 | 0.7627 |
| textknn-finetuned | 0.0298 | -0.0533 [-0.0585, -0.0484] | 0.0588 | 0.2465 |
| pustak-hybrid | 0.0815 | -0.0016 [-0.0058, 0.0025] | 0.1633 | 0.0038 |

### Goodreads

The best tuned baseline by NDCG is ials. The hybrid scores slightly higher. The paired difference and its 95% interval are +0.0012 [-0.0003, 0.0028]. The interval crosses zero, so the comparison shows no clear difference.

Three [targets](SCOREBOARD.md#targets) remain unmet. M1 shows no proven ranking gain over the best tuned baseline. R1 has no recorded Colab run. R2 has no recorded run of the Deploy button.

| Model | NDCG@20 | NDCG@20 difference (paired 95% interval) | Recall@50 | Long-tail share@50 |
| --- | ---: | ---: | ---: | ---: |
| toppop | 0.0480 | -0.0512 [-0.0530, -0.0493] | 0.0954 | 0.0000 |
| itemknn | 0.0928 | -0.0064 [-0.0080, -0.0047] | 0.1826 | 0.0123 |
| rp3beta | 0.0961 | -0.0031 [-0.0048, -0.0014] | 0.1876 | 0.0742 |
| ials | 0.0992 | +0.0000 [0.0000, 0.0000] | 0.1884 | 0.0000 |
| sansa | not run | not run | not run | not run |
| sasrec | not run | not run | not run | not run |
| textknn-base | 0.0048 | -0.0944 [-0.0962, -0.0926] | 0.0116 | 0.6236 |
| textknn-finetuned | 0.0361 | -0.0631 [-0.0649, -0.0614] | 0.0787 | 0.3731 |
| pustak-hybrid | 0.1004 | +0.0012 [-0.0003, 0.0028] | 0.2001 | 0.0378 |

![Ranking accuracy against long-tail share on the open track. Each point represents a setting of the hidden gems control.](assets/chart-gems-open.svg)

M4 uses `open` to compare the shipped mood encoder with its teacher on English subject queries. See the [query results](SCOREBOARD.md#queries) and [M4 decision](SCOREBOARD.md#targets).

The S8 figures for 19 December 2026 (UTC) use `site/tests/measure.mjs` on the same host with the same browser settings for both sites. See the [S8 measurements and limits](SCOREBOARD.md#site).

| Site | Time to first pick with an empty cache (ms) | Compressed first-load bytes |
| --- | ---: | ---: |
| Pustak | 1976 | 310768 |
| movie-recommendation-system-topaz.vercel.app | 2767 | 1142318 |

**Unmet targets**

M1, R1, R2

## Local setup

Install `uv`. From the repository root, let `uv` install Python 3.13 and create the project environment.

```sh
uv python install 3.13
uv sync --python 3.13
```

For encoder training, run `uv sync --extra encoder`. For SANSA, install the SuiteSparse development files (`libsuitesparse-dev` on Debian) and run `uv sync --extra baselines`. To use both, run `uv sync --extra encoder --extra baselines`.

## Fine-tune it

[![Open the fine-tuning notebook in Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/Prasha0x0/reads.prashansa.com.np/blob/main/notebooks/finetune.ipynb)

Free-runtime verification is pending. Each track ships a text encoder fine-tuned on a small budget. The training recipe supports the full budget. The notebook trains the encoder on book pairs from the `open` track and compares it with the base encoder on validation readers.

For local training, install the encoder extra and [prepare the `open` data and frozen split](docs/DATA.md#rebuild-the-data). From the project root, run this command.

```sh
uv run pustak train-encoder --track open
```

For the `q3` mood student, follow the [query build and evaluation procedure](docs/EVALUATION.md#tune-and-measure). It keeps evaluation subjects out of student training.

## Deploy your own

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Prasha0x0/reads.prashansa.com.np/tree/main/site)

Button deployment verification is pending. If the copy lacks `package.json` or the site sources, use the [full repository procedure](docs/DEPLOY.md#deploy-from-your-computer).

To open the site locally, use Node.js 26. Start in the root of the full repository.

```sh
cd site
npm ci
npm run build
npm run preview -- --local
```

Open the local address printed by Wrangler (usually `http://localhost:8787`). Press Ctrl+C to stop the preview.

For manual deployment, start again in the repository root.

```sh
cd site && npm ci && npm run build && npx wrangler deploy
```

To use your own models, export the site files and upload the manifest and its parts to a GitHub Release. Point `site/models.lock.json` at that release and rebuild. The [deployment guide](docs/DEPLOY.md#use-your-own-model-files) gives the export command, repository setting, file names and checks.

## Data and licences

Both versions use the same catalogue. The `open` version uses goodbooks-10k ratings and Open Library lists. You can redistribute its data under the [source licences](docs/DATA.md).

The `goodreads` version learns from the UCSD Goodreads Book Graph. UCSD limits its source data to academic use and asks readers to keep the data private. Pustak distributes the model files for research and personal, non-commercial use. Whether UCSD's terms also apply to those files remains unsettled. See the [UCSD source policy](https://mengtingwan.github.io/data/goodreads.html). Choose `open` for use without the UCSD restriction.

Open Library and Wikidata supply book data. The Internet Archive asserts no new rights over Open Library data and asks contributors to use CC0. Wikidata uses CC0. Some descriptions come from publishers. Open Library supplies covers, which belong to their publishers and artists. The goodbooks-10k ratings sample by Zygmunt Zajac and the Wikipedia summaries use the [Creative Commons Attribution-ShareAlike licence](https://creativecommons.org/licenses/by-sa/4.0/). Each summary links to its article.

The reader includes selected Standard Ebooks editions of works in the US public domain. The last chapter shows the edition credits, source links, licence, colophon and uncopyright text. Outside the US, check your local copyright law.

To request removal of a record or description, identify the work and the material in the [removal form](https://github.com/Prasha0x0/reads.prashansa.com.np/issues/new?template=removal.yml).

## Talks

- [Explainer (PDF)](decks/explainer.pdf)
- [Showcase (PDF)](decks/showcase.pdf)

## Limits

The `open` ratings sample is goodbooks-10k. It covers ten thousand popular books and dates from 2017. Picks for other books rely mainly on text, with some evidence from Open Library lists. UCSD data is for academic use only. Wikidata covers about 18.1 percent of the works. Covers depend on Open Library. You can turn off cover and Wikipedia requests in settings.

## Citation

Prashansa Tuladhar. *Pustak: open book picks that run in your browser*. Version 1.0.0, 18 December 2026. [Citation record](CITATION.cff).

For the `goodreads` version, also cite these papers.

- Mengting Wan and Julian McAuley. *Item Recommendation on Monotonic Behavior Chains*. [RecSys 2018](https://doi.org/10.1145/3240323.3240369).
- Mengting Wan, Rishabh Misra, Ndapa Nakashole and Julian McAuley. *Fine-Grained Spoiler Detection from Large-Scale Review Corpora*. [ACL 2019](https://aclanthology.org/P19-1248/).
