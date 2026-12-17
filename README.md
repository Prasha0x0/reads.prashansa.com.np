<h1 align="center">Pustak</h1>

<p align="center">Find your next book from the books you love, with a reason for each pick.</p>

<p align="center">
  <a href="https://reads.prashansa.com.np"><img src="https://img.shields.io/badge/site-read%20with%20Pustak-285943" alt="Open the live site"></a>
  <a href="https://colab.research.google.com/github/Prasha0x0/reads.prashansa.com.np/blob/main/notebooks/quickstart.ipynb"><img src="https://colab.research.google.com/assets/colab-badge.svg" alt="Open the quickstart in Colab"></a>
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/Prasha0x0/reads.prashansa.com.np/tree/main/site"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare"></a>
  <a href="{{link:hf-model}}"><img src="https://img.shields.io/badge/Hugging%20Face-model-ffdc75" alt="Model on Hugging Face"></a>
  <a href="{{link:hf-dataset}}"><img src="https://img.shields.io/badge/Hugging%20Face-dataset-ffdc75" alt="Dataset on Hugging Face"></a>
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

Try the [quickstart in Colab](https://colab.research.google.com/github/Prasha0x0/reads.prashansa.com.np/blob/main/notebooks/quickstart.ipynb) to get picks from a sample shelf, change the controls and explore the taste map.

## How it works

![Book records and reading histories supply the model files. The browser combines those files with the reader's shelf to rank books and explain each pick.](assets/pipeline.svg)

Pustak adds weighted scores for shared reading patterns, similarity in book text and popularity. A book you liked adds weight to related books. A book you disliked subtracts weight. The hidden gems control reduces the weight of popularity. The variety control spreads picks across less similar books. Pustak removes books already on your shelf and shows which shelf books contributed most to each pick.

See the [model description](docs/MODELS.md) for the score and the [architecture](docs/ARCHITECTURE.md) for how the browser computes it.

## Results

NDCG@20 rewards picks that match a reader's withheld books near the top of the list. Recall@50 measures how many withheld books appear among the picks. Long-tail share measures how often the model picks books outside the most popular fifth. Each interval gives the paired difference in NDCG@20 from the best tuned baseline for that track.

### Open

Best tuned baseline by NDCG@20: {{sb:open.best_baseline.name}}.

| Model | NDCG@20 | Difference from baseline (95% interval) | Recall@50 | Long-tail share |
| --- | ---: | ---: | ---: | ---: |
| toppop | {{sb:open.toppop.ndcg@20}} | {{sb:open.toppop.delta_ci95}} | {{sb:open.toppop.recall@50}} | {{sb:open.toppop.long_tail_share}} |
| itemknn | {{sb:open.itemknn.ndcg@20}} | {{sb:open.itemknn.delta_ci95}} | {{sb:open.itemknn.recall@50}} | {{sb:open.itemknn.long_tail_share}} |
| rp3beta | {{sb:open.rp3beta.ndcg@20}} | {{sb:open.rp3beta.delta_ci95}} | {{sb:open.rp3beta.recall@50}} | {{sb:open.rp3beta.long_tail_share}} |
| ials | {{sb:open.ials.ndcg@20}} | {{sb:open.ials.delta_ci95}} | {{sb:open.ials.recall@50}} | {{sb:open.ials.long_tail_share}} |
| sansa | {{sb:open.sansa.ndcg@20}} | {{sb:open.sansa.delta_ci95}} | {{sb:open.sansa.recall@50}} | {{sb:open.sansa.long_tail_share}} |
| textknn-base | {{sb:open.textknn-base.ndcg@20}} | {{sb:open.textknn-base.delta_ci95}} | {{sb:open.textknn-base.recall@50}} | {{sb:open.textknn-base.long_tail_share}} |
| textknn-finetuned | {{sb:open.textknn-finetuned.ndcg@20}} | {{sb:open.textknn-finetuned.delta_ci95}} | {{sb:open.textknn-finetuned.recall@50}} | {{sb:open.textknn-finetuned.long_tail_share}} |
| pustak-hybrid | {{sb:open.pustak-hybrid.ndcg@20}} | {{sb:open.pustak-hybrid.delta_ci95}} | {{sb:open.pustak-hybrid.recall@50}} | {{sb:open.pustak-hybrid.long_tail_share}} |

### Goodreads

Best tuned baseline by NDCG@20: {{sb:goodreads.best_baseline.name}}.

| Model | NDCG@20 | Difference from baseline (95% interval) | Recall@50 | Long-tail share |
| --- | ---: | ---: | ---: | ---: |
| toppop | {{sb:goodreads.toppop.ndcg@20}} | {{sb:goodreads.toppop.delta_ci95}} | {{sb:goodreads.toppop.recall@50}} | {{sb:goodreads.toppop.long_tail_share}} |
| itemknn | {{sb:goodreads.itemknn.ndcg@20}} | {{sb:goodreads.itemknn.delta_ci95}} | {{sb:goodreads.itemknn.recall@50}} | {{sb:goodreads.itemknn.long_tail_share}} |
| rp3beta | {{sb:goodreads.rp3beta.ndcg@20}} | {{sb:goodreads.rp3beta.delta_ci95}} | {{sb:goodreads.rp3beta.recall@50}} | {{sb:goodreads.rp3beta.long_tail_share}} |
| ials | {{sb:goodreads.ials.ndcg@20}} | {{sb:goodreads.ials.delta_ci95}} | {{sb:goodreads.ials.recall@50}} | {{sb:goodreads.ials.long_tail_share}} |
| sansa | {{sb:goodreads.sansa.ndcg@20}} | {{sb:goodreads.sansa.delta_ci95}} | {{sb:goodreads.sansa.recall@50}} | {{sb:goodreads.sansa.long_tail_share}} |
| sasrec | {{sb:goodreads.sasrec.ndcg@20}} | {{sb:goodreads.sasrec.delta_ci95}} | {{sb:goodreads.sasrec.recall@50}} | {{sb:goodreads.sasrec.long_tail_share}} |
| textknn-base | {{sb:goodreads.textknn-base.ndcg@20}} | {{sb:goodreads.textknn-base.delta_ci95}} | {{sb:goodreads.textknn-base.recall@50}} | {{sb:goodreads.textknn-base.long_tail_share}} |
| textknn-finetuned | {{sb:goodreads.textknn-finetuned.ndcg@20}} | {{sb:goodreads.textknn-finetuned.delta_ci95}} | {{sb:goodreads.textknn-finetuned.recall@50}} | {{sb:goodreads.textknn-finetuned.long_tail_share}} |
| pustak-hybrid | {{sb:goodreads.pustak-hybrid.ndcg@20}} | {{sb:goodreads.pustak-hybrid.delta_ci95}} | {{sb:goodreads.pustak-hybrid.recall@50}} | {{sb:goodreads.pustak-hybrid.long_tail_share}} |

![Ranking accuracy against long-tail share on the open track. Each point represents a setting of the hidden gems control.](assets/chart-gems-open.svg)

The site comparison uses the same browser settings on the same day.

| Site | Time to first pick with an empty cache (ms) | First load (bytes) |
| --- | ---: | ---: |
| Pustak | {{sb:site.s3a.cold_ms}} | {{sb:site.first_load_bytes}} |
| Reference | {{sb:reference.ttfr_ms}} | {{sb:reference.first_load_bytes}} |

**What is not met yet**: {{sb:not_met_list}}

## Fine-tune it

[![Open the fine-tuning notebook in Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/Prasha0x0/reads.prashansa.com.np/blob/main/notebooks/finetune.ipynb)

The notebook trains the encoder on pairs of books from the `open` track and compares it with the base encoder on validation readers. The measured run took {{sb:finetune.minutes}} minutes on {{sb:finetune.hardware}}.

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

Open Library and Wikidata supply book data. The Internet Archive asserts no new rights over Open Library data and asks contributors to use CC0. Wikidata uses CC0. Some descriptions come from publishers. Open Library supplies covers, which belong to their publishers and artists. The ratings sample comes from goodbooks-10k by Zygmunt Zajac, under CC BY-SA 4.0. Each Wikipedia summary uses CC BY-SA 4.0 and links to the article.

To request removal of a record or description, identify the work and the material in the [removal form](https://github.com/Prasha0x0/reads.prashansa.com.np/issues/new?template=removal.yml).

## Talks

- [Explainer (PDF)](decks/explainer.pdf)
- [Showcase (PDF)](decks/showcase.pdf)

## Limits

The `open` ratings sample covers about {{sb:open.ratings_sample.books}} popular books from {{sb:open.ratings_sample.year}}. Picks for other books rely mainly on text, with some evidence from Open Library lists. UCSD data is for academic use only. Wikidata covers about {{sb:catalogue.wikidata_coverage_pct}}% of the works. Covers depend on Open Library. You can turn off cover and Wikipedia requests in settings.

## Citation

Use [CITATION.cff](CITATION.cff) to cite Pustak. For the `goodreads` version, also cite the papers listed with the [UCSD Goodreads Book Graph](https://mengtingwan.github.io/data/goodreads.html).

- Mengting Wan and Julian McAuley. *Item Recommendation on Monotonic Behavior Chains*. RecSys 2018.
- Mengting Wan, Rishabh Misra, Ndapa Nakashole and Julian McAuley. *Fine-Grained Spoiler Detection from Large-Scale Review Corpora*. ACL 2019.
