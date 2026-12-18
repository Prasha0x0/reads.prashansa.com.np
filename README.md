<h1 align="center">Pustak</h1>

<p align="center">Find your next book from the books you love, with a reason for each pick.</p>

<p align="center">
  <a href="https://reads.prashansa.com.np"><img src="https://img.shields.io/badge/site-read%20with%20Pustak-285943" alt="Open the live site"></a>
  <a href="https://colab.research.google.com/github/Prasha0x0/reads.prashansa.com.np/blob/main/notebooks/quickstart.ipynb"><img src="https://colab.research.google.com/assets/colab-badge.svg" alt="Open the quickstart in Colab"></a>
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/Prasha0x0/reads.prashansa.com.np/tree/main/site"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare"></a>
  <a href="https://github.com/Prasha0x0/reads.prashansa.com.np/actions/workflows/ci.yml"><img src="https://github.com/Prasha0x0/reads.prashansa.com.np/actions/workflows/ci.yml/badge.svg" alt="CI workflow status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/code-MIT-lightgrey" alt="MIT licence for the code"></a>
</p>

<p align="center">
  <a href="https://reads.prashansa.com.np">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.webp">
      <img src="assets/hero-light.webp" alt="Book covers in the picks view. Each pick names a book on the reader's shelf that helped put it on the list.">
    </picture>
  </a>
</p>

## What it is

Pustak means “book” in Nepali. It uses your shelf to find books you might like. Move the controls to find hidden gems or to get a wider mix of books. Give a pick a thumbs up or down to change the order during your visit.

- **Private.** Your library and feedback stay in your browser.
- **Explained.** Each pick shows which books on your shelf contributed to its score.
- **Measured.** The [scoreboard](SCOREBOARD.md) compares models on the same test readers within each track.

## Try it

Open [Pustak](https://reads.prashansa.com.np) and select **Import your library**. Choose an export from Goodreads, StoryGraph, LibraryThing or Open Library. Review any books that did not match. You can also select **Pick a few books** to start without a file.

Both model versions share the starting shelves. Each book shows why it qualifies. For example, the South Asian shelf looks for a title or author name in Devanagari, or a catalogue subject that names the region. On the taste map, short labels describe each cluster of books. The map leaves out terms that appear in a majority of clusters.

Try the [quickstart in Colab](https://colab.research.google.com/github/Prasha0x0/reads.prashansa.com.np/blob/main/notebooks/quickstart.ipynb) to get picks from a sample shelf, change the controls and explore the taste map.

## How it works

![Book records and reading histories supply the model files. The browser combines those files with the reader's shelf to rank books and explain each pick.](assets/pipeline.svg)

Pustak combines shared reading patterns, similarity in book text and popularity. Validation selects how each track uses your shelf. The rating mode uses the strength of your ratings. The binary mode gives equal weight to books that meet the model's threshold. Pustak removes books already on your shelf and shows which shelf books contributed most to each pick.

The hidden gems control reduces the weight of popularity. The variety control spreads picks across less similar books. During a session, the bandit uses the fused score as a fixed offset. Your thumbs up or down updates a separate correction that the bandit adds to that score.

See the [model description](docs/MODELS.md) for the score and the [architecture](docs/ARCHITECTURE.md) for how the browser computes it.

## Results

NDCG gives more weight to a withheld book when it appears near the top of the list. Recall at cutoff `k` is `hits / min(k, relevant)`, where `relevant` counts the reader's eligible withheld books. Long-tail share measures how often the model picks books outside the most popular group. Each interval gives the paired difference in NDCG from the best tuned baseline on that track. The [scoreboard](SCOREBOARD.md) gives the rank cutoffs and confidence level.

Both tracks skip EASE because their candidate sets exceed the [EASE limit](config/acceptance.json). SANSA uses a resumable tuning search on `open`. The `goodreads` SANSA fit exceeds available memory. The scoreboard reports SASRec when its runs exist and shows `not run` otherwise.

### Open

The best tuned baseline by NDCG is rp3beta.

| Model | NDCG | Difference from baseline (paired interval) | Recall | Long-tail share |
| --- | ---: | ---: | ---: | ---: |
| toppop | 0.0372 | -0.0397 [-0.0446, -0.0348] | 0.0551 | 0.0000 |
| itemknn | 0.0736 | -0.0033 [-0.0071, 0.0005] | 0.1456 | 0.0038 |
| rp3beta | 0.0768 | +0.0000 [0.0000, 0.0000] | 0.1495 | 0.0209 |
| ials | 0.0749 | -0.0019 [-0.0062, 0.0023] | 0.1526 | 0.0000 |
| sansa | not run | not run | not run | not run |
| textknn-base | 0.0044 | -0.0725 [-0.0773, -0.0678] | 0.0063 | 0.7572 |
| textknn-finetuned | 0.0121 | -0.0648 [-0.0696, -0.0600] | 0.0202 | 0.6109 |
| pustak-hybrid | 0.0786 | +0.0017 [-0.0003, 0.0037] | 0.1562 | 0.0049 |

### Goodreads

The best tuned baseline by NDCG is ials.

| Model | NDCG | Difference from baseline (paired interval) | Recall | Long-tail share |
| --- | ---: | ---: | ---: | ---: |
| toppop | 0.0480 | -0.0512 [-0.0530, -0.0493] | 0.0954 | 0.0000 |
| itemknn | 0.0928 | -0.0064 [-0.0080, -0.0047] | 0.1826 | 0.0123 |
| rp3beta | 0.0961 | -0.0031 [-0.0048, -0.0014] | 0.1876 | 0.0742 |
| ials | 0.0992 | +0.0000 [0.0000, 0.0000] | 0.1884 | 0.0000 |
| sansa | not run (memory limit) | | | |
| sasrec | [See run status and results](SCOREBOARD.md) | | | |
| textknn-base | 0.0050 | -0.0942 [-0.0960, -0.0925] | 0.0109 | 0.6685 |
| textknn-finetuned | 0.0093 | -0.0899 [-0.0917, -0.0881] | 0.0210 | 0.5114 |
| pustak-hybrid | 0.0976 | -0.0016 [-0.0032, -0.0001] | 0.1940 | 0.0324 |

![Ranking accuracy against long-tail share on the open track. Each point represents a setting of the hidden gems control.](assets/chart-gems-open.svg)

The site comparison uses the same browser settings on the same day.

| Site | Time to first pick with an empty cache (ms) | First load (bytes) |
| --- | ---: | ---: |
| Pustak | 2133 | 437439 |
| Reference | 2850 | 1142317 |

**What is not met yet**

M1, M4, S2, S6, R1, R2, R3

## Fine-tune it

[![Open the fine-tuning notebook in Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/Prasha0x0/reads.prashansa.com.np/blob/main/notebooks/finetune.ipynb)

Each track ships a text encoder fine-tuned on a small budget. The training recipe supports the full budget. The notebook trains the encoder on book pairs from the `open` track and compares it with the base encoder on validation readers.

To train locally, prepare the `open` data and splits, then run this command from the project root.

```sh
uv run pustak train-encoder --track open
```

## Deploy your own

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Prasha0x0/reads.prashansa.com.np/tree/main/site)

For manual deployment, start in the root of the full repository.

```sh
cd site && npm ci && npm run build && npx wrangler deploy
```

To use your own models, export the site files and upload the manifest and its parts to a GitHub Release. Point `site/models.lock.json` at that release and rebuild. The [deployment guide](docs/DEPLOY.md) gives the export command, file names and checks.

## Data and licences

Both versions use the same catalogue. The `open` version uses goodbooks-10k ratings and Open Library lists. You can redistribute its data under the [source licences](docs/DATA.md).

The `goodreads` version learns from the UCSD Goodreads Book Graph. UCSD permits academic use only and asks readers to keep the data private. Pustak distributes only the weights and derived files for research and personal, non-commercial use. Whether the dataset terms cover trained weights remains unsettled. Choose `open` for use without the UCSD restriction.

Open Library and Wikidata supply book data. The Internet Archive asserts no new rights over Open Library data and asks contributors to use CC0. Wikidata uses CC0. Some descriptions come from publishers. Open Library supplies covers, which belong to their publishers and artists. The goodbooks-10k ratings sample by Zygmunt Zajac and the Wikipedia summaries use the [Creative Commons Attribution-ShareAlike licence](https://creativecommons.org/licenses/by-sa/4.0/). Each summary links to its article.

To request removal of a record or description, identify the work and the material in the [removal form](https://github.com/Prasha0x0/reads.prashansa.com.np/issues/new?template=removal.yml).

## Talks

- [Explainer (PDF)](decks/explainer.pdf)
- [Showcase (PDF)](decks/showcase.pdf)

## Limits

The `open` ratings sample is goodbooks-10k: ratings of ten thousand popular books, collected in 2017. Picks for other books rely mainly on text, with some evidence from Open Library lists. UCSD data is for academic use only. Wikidata covers about 18.1 percent of the works. Covers depend on Open Library. You can turn off cover and Wikipedia requests in settings.

## Citation

Use [CITATION.cff](CITATION.cff) to cite Pustak. For the `goodreads` version, also cite the papers listed with the [UCSD Goodreads Book Graph](https://mengtingwan.github.io/data/goodreads.html).

- Mengting Wan and Julian McAuley. *Item Recommendation on Monotonic Behavior Chains*. RecSys.
- Mengting Wan, Rishabh Misra, Ndapa Nakashole and Julian McAuley. *Fine-Grained Spoiler Detection from Large-Scale Review Corpora*. ACL.
