# Evaluation

The test represents a new reader who imports a library. The model sees part of that
library. It ranks books for the reader. The test checks where the remaining books appear
in the list. Run each test separately on the `open` and `goodreads` tracks.

## Prepare the data

1. Group readers by history length. Use a fixed seed to assign readers to training,
   validation and test groups in an 80/10/10 split. Each reader belongs to one group.
2. For `goodreads`, use the update date. Use the date added if the update date is
   unavailable. For `open`, check the order of the raw ratings file before using row
   position as time. Count blocks of consecutive rows from the same reader. If there
   are fewer than 1.5 blocks per reader, use the fallback below. Keep the order check.
3. For an ordered track, set one time cut at the 90th percentile of rows with a time.
   Treat open to-read entries as earlier than the cut. Train on earlier interactions
   from training readers. Discard their later interactions. For each validation or test
   reader, use earlier interactions as the known library (fold-in). Keep negative
   feedback there. For the answer set (holdout), use positive interactions at or after
   the cut. Exclude works the reader saw before the cut. A rating of four or five, or
   a read shelf entry without a rating, counts as positive. Exclude entries marked
   as unfinished (`dnf`) from positives.
4. For the `open` fallback, use all training histories. For each evaluation reader,
   select one fifth of the positive interactions at random with a fixed seed. Use these
   as the holdout and the rest as fold-in. This test cannot measure prediction across a
   global time cut. State this limit with the results.
5. Map list entries to works. Use each Open Library list as a training basket on `open`.
   Select two percent of observed works uniformly with a fixed seed for the cold-item
   test. Remove these works from training and fold-in, including training baskets.
6. Rank every work seen in training and every selected cold work. Mask each work in the
   reader's fold-in. Drop holdout works outside the candidate set. Keep readers with at
   least five fold-in works and one eligible holdout work. Record exclusions in the split
   run. For the cold test, restrict the holdout to cold works and keep the same ranking
   set. A separate evaluation over the full catalogue remains to be done.
7. Save the split files. Record each track's SHA-256 digest in `config/splits.json`.
   Use the same split and candidate set for every model compared on that track.

## Tune and measure

Use Bayesian search on one fixed sample of up to 10,000 validation readers per track.
Read the trial budget from `config/tuning/budget.toml`. Complete 30 trials per model
on `open` and 20 on `goodreads`. If the search space is empty, run one trial and set
`space_empty` to true. For GPU models on `goodreads`, use the same fixed fifth of
training readers during the search. Publish each trial.

Fix the best settings before opening the test histories. Fit those settings on the
full training set. Record the tuning run id in each test run. Use the same model,
track, split digest and winning parameters. Record the seed separately. Use at least
three seeds for neural models. M1 requires three distinct SASRec seeds on a track
that lists SASRec.

Calculate recall and normalized discounted cumulative gain (NDCG) at ranks 20 and 50
for each reader. Recall divides the number of hits by the smaller of the cutoff and
the holdout size. NDCG gives more weight to hits near the top. For each reader, take
the mean score across seeds. Give each reader equal weight in the model mean.

At rank 50, report the share of works reached, the Gini coefficient of pick counts,
the mean popularity of picks and the share outside the most popular fifth of works.
Report novelty as mean negative log base two popularity probability. For diversity,
subtract the mean cosine similarity between pairs of picks from one. Use the same
reference vectors for every model.

For each track and test subset, select the listed tuned baseline with the highest
mean NDCG at rank 20. Match each model's scores to that baseline by reader id. Both
models must cover the same readers and use the same split digest. Subtract the
baseline score from the model score for each reader. Sample the paired differences
with replacement 10,000 times with seed zero. Report the mean difference and its
2.5th and 97.5th bootstrap percentiles.

For each comparison, count the share of bootstrap means at or below zero and the share
at or above zero. Double the smaller share and cap the result at one. Apply the Holm
correction across the comparisons on each track. The reference row has a difference
of zero. M1 and M2 use the lower limit of the paired interval.

Publish the gems and variety curves with accuracy, long-tail share and diversity.
For queries, publish recall and NDCG on subject queries and on judged handwritten
queries in English, Nepali and Hindi. For session feedback, simulate a positive
response when a pick is in the reader's test holdout. Report hit rates after five,
ten and twenty steps for no update, greedy update and Thompson sampling.

## Acceptance rules

These values are limits for the tests. Measured results belong in `SCOREBOARD.md`.

| Id | Rule |
| --- | --- |
| M1 | On each track, compare the tuned hybrid with the best listed tuned baseline on test NDCG@20. The lower limit of the paired difference must exceed zero. |
| M2 | On cold works in each track, compare the tuned fine-tuned text encoder with the tuned base encoder on Recall@50. The lower limit of the paired difference must exceed zero. |
| M3 | At maximum gems, long-tail share must reach twice its value at zero on each track. The relative NDCG loss at rank 20 must be at most 25 percent. |
| M4 | On the default track, the shipped encoder must keep at least 90 percent of the teacher's recall on English subject queries at rank 50. The same encoder must report recall at rank 50 for Nepali and Hindi subject queries and for all three handwritten sets. These five sets have no minimum score. |
| M5 | After ten steps, Thompson sampling must reach or exceed the no-update hit rate on each track. Include the greedy result. |
| M6 | Check each split digest against the track registry. Each baseline and candidate test run must identify a matching tuning run. Each tuning run must use the validation part and validation readers. Check its completed trials and budget against the track budget. An empty search space requires one completed trial. |
| S1 | On first load, compressed home page HTML, CSS and JavaScript together must fit in 60 KiB. Fonts must fit in 80 KiB. Exclude images. Count zero model requests before interaction. |
| S2 | Run mobile Lighthouse on `/`, `/book/`, `/map/` and `/how/`. Each page must score at least 95 for performance and SEO, and 100 for accessibility and best practices. |
| S3a | Import the 500-book example. First picks must appear within 15 seconds with a cold cache and two seconds with a warm cache. |
| S3b | Full-quality picks must appear within three seconds with a warm cache. Record the cold time. |
| S4 | Once the encoder loads, a vibe query must finish within 300 milliseconds. |
| S5 | Keep each build file below 25 MiB and each model part at or below 20 MiB. Allow at most 15,000 files and 300,000,000 bytes in total. Omit `route`, `routes`, `custom_domain` and `run_worker_first` from the site configuration. Keep model files out of the Git index. |
| S6 | Check the request log during import, recommendations, map use and query search. Allow only the configured cover and redirect hosts, and Wikipedia on a book page. With external requests off, allow zero third-party hosts. |
| S7 | After one visit, the scripted session must work offline. |
| S8 | Measure both sites with the same script on the same host and day. Pustak must use fewer first-load bytes and take less time to give the first recommendation. |
| R1 | Save evidence that fine-tuning finished on a free Colab T4 within 45 minutes and that quickstart finished on a free CPU runtime. |
| R2 | Save evidence of a working Deploy button copy. If deployment fails, record the failure and give the manual procedure in the README. |
| R3 | Check metric claims in the configured documents, cards, deck sources and site data against the report or run metrics at the published precision. Review claims the script cannot read. |

For S3a, S3b and S4, use Chromium on the fixed measurement host. Apply fourfold CPU
throttling and the Fast 4G network preset. Record the preset values in the run.
For S2, use the standard mobile Lighthouse preset.

## Build the scoreboard

From the repository root, run this command.

```sh
uv run pustak scoreboard --check --report SCOREBOARD.md
```

Use `--runs DIR` to read another run directory. Use `--acceptance FILE` to select a
target file. Omit `--report` to print the report. For each model, track, part, subset
and seed, the tables use the latest finished evaluation. Each model row gives the
seed count and run ids. The query table keeps the latest run for each track, model
and query set. M4 uses `default_track` from the acceptance file if present.
Otherwise it uses the first track in `tracks`.

Historical runs do not enter the comparisons. The tuning table uses the trial counts
from the latest tuning run for each model and track. M6 also checks earlier finished
runs. A later tuning run cannot repair missing evidence in an earlier test run.

Read the target lines at the end. Each failure gives its scope and the evidence
that decided it. Missing evidence fails the target. To record a deferral, put the
target id and a nonempty reason in `config/deferred.json`, as a JSON object mapping
ids to reasons. The command returns zero when each target passes or has a recorded
deferral. Check each deferred line before citing the summary.

Targets may only become stricter. Keep the original floor in
`tests/fixtures/acceptance-floor.json`. Record the reason for each change here and in
the project ledger. Regenerate the report after changing the runs or the rules.
