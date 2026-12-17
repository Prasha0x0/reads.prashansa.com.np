<!--
  DRAFT. Phase P7 of the plan rewrites this file. Every number must come from SCOREBOARD.md.
  Lines that start with "TODO" in comments must not survive to the first push.
-->

<h1 align="center">Pustak</h1>

<p align="center">
  Book picks that stay on your device.<br>
  An open book recommender: data, weights, training code and a scoreboard, with a site that does all the work in your browser.
</p>

<p align="center">
  <a href="https://reads.prashansa.com.np/"><img src="https://img.shields.io/badge/site-reads.prashansa.com.np-2ea44f" alt="Open the site"></a>
  <a href="https://colab.research.google.com/github/Prasha0x0/reads.prashansa.com.np/blob/main/notebooks/quickstart.ipynb"><img src="https://colab.research.google.com/assets/colab-badge.svg" alt="Open the quickstart in Colab"></a>
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/Prasha0x0/reads.prashansa.com.np/tree/main/site"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare"></a>
  <!-- TODO(P6): Hugging Face model and dataset badges, CI badge -->
  <a href="LICENSE"><img src="https://img.shields.io/badge/code-MIT-lightgrey" alt="MIT License"></a>
</p>

<!-- TODO(P7): hero image, light and dark, linked to the site:
<p align="center">
  <a href="https://reads.prashansa.com.np/"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.webp">
    <img src="assets/hero-light.webp" width="760" alt="DESCRIBE THE SCREENSHOT">
  </picture></a>
</p>
-->

## What it is

Pustak (Nepali for "book") gives you book picks from the books you already read. Import your Goodreads, StoryGraph, LibraryThing or Open Library export, or pick a few books by hand. Each pick shows which of your books caused it. Two controls move the picks from familiar to hidden gems and from focused to varied. Thumbs up and down change the picks at once.

- **Private.** No account, no backend, no analytics. Your library stays in your browser.
- **Explained.** Each reason is a part of the score, not a story written afterwards.
- **Measured.** Every model is compared with tuned baselines on the same split, with confidence intervals ([SCOREBOARD.md](SCOREBOARD.md)).

## Try it

<!-- TODO(P7) -->

## How it works

<!-- TODO(P7): one SVG diagram (assets/pipeline.svg) and the score in words; link docs/MODELS.md -->

## Results

<!-- TODO(P7): summary of SCOREBOARD.md for both versions, the slider chart, the reference comparison, what is not met yet -->

## Fine-tune it

[![Open the fine-tuning notebook in Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/Prasha0x0/reads.prashansa.com.np/blob/main/notebooks/finetune.ipynb)

<!-- TODO(P7): hardware, time, the local route with uv -->

## Deploy your own

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Prasha0x0/reads.prashansa.com.np/tree/main/site)

<!-- TODO(P7): the manual route with wrangler, and how to swap in your own model files -->

## Data and licences

<!-- TODO(P7): the two model versions, the goodreads caveat, attribution (SPEC 6.5 and 6.6) -->

## Talks

<!-- TODO(P7): the explainer and showcase decks with PDF links -->

## Limits

<!-- TODO(P7) -->

## Citation

<!-- TODO(P6): CITATION.cff -->
