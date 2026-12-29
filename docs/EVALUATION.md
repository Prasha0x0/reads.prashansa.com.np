# Evaluation

The test represents a new reader who imports a library. The model sees part of the library and ranks books for that reader. The test checks where the reader's remaining books appear in the list. Run reader evaluations on each track that supports the model.

## Prepare the data

- Group readers by history length. Use a fixed seed to assign each reader to a training, validation or test group. The groups do not overlap.
- For `goodreads`, use the update date. Use the date added if the update date is unavailable. For `open`, use row position in the raw ratings file as a time order. The order check counts blocks of consecutive rows from the same reader. Keep its result in `data/proc/order-open.json`.
- For each ordered track, use a global time cut. Count `open` to-read entries as earlier than the cut. Train on earlier interactions from training readers. Discard their later interactions. For each validation or test reader, use the earlier interactions as the known library (fold-in). Keep negative feedback there. Use later positive interactions, including those at the cut, as the answer set (holdout). Exclude works that the reader saw before the cut. High ratings and read shelf entries without ratings count as positive. Exclude entries marked as unfinished (`dnf`) from positives.
- If the `open` source fails the order check, the fallback uses all training histories. For each evaluation reader, it samples positives for the holdout with a fixed seed and uses the rest as fold-in. Report the use of this fallback because it cannot measure prediction across a global time cut.
- Map list entries to works. Use each Open Library list as a training basket on `open`. Sample observed works uniformly with a fixed seed for the cold-item test. Remove these works from training and fold-in, including training baskets.
- Rank every work seen in training and every selected cold work. Mask the reader's fold-in works. Drop holdout works outside the candidate set. Keep readers who meet the minimum fold-in size and have an eligible holdout work. Record exclusions in the split run. For the cold test, restrict the holdout to cold works and keep the same ranking set.
- Save the split files. Record each track's split digest in `config/splits.json`. Use the same split and candidate set for every ranking model compared on that track.

The [split implementation](../src/pustak/splits.py) defines the group sizes, cut, fallback sample, positive rating threshold and minimum history.

## Tune and measure

Start with the [frozen `open` split](DATA.md#rebuild-the-data) and the [local training environment](../README.md#local-setup). Train the encoder. Export both sets of book vectors before tuning models that use text.

```sh
uv run pustak train-encoder --track open
uv run pustak embed --track open --model base
uv run pustak embed --track open --model finetuned
```

Use `pustak tune` for the model and track. Run Bayesian search on a fixed sample of validation readers. Read the standard trial budgets from `config/tuning/budget.toml`. Record the budget and completed trials in the tuning run. If the search space is empty, evaluate the fixed settings and set `space_empty` to true. The scoreboard reads this flag from the run metrics or the run configuration. Keep the training sample fixed across trials that use a sample. Publish each trial.

For the hybrid, use validation to choose between `rating` and `binary` profile weights. Rating weights use the strength of the reader's ratings. Binary weights give equal weight to books that meet the collaborative filter's threshold. Select the mode and the other hybrid settings before scoring test readers. The shipped text encoder uses a small fine-tuning budget. The training recipe also supports the full budget. Compare the fine-tuned encoder and the base encoder on the same cold works.

| Track | Baseline | Test status and reason |
| --- | --- | --- |
| `open` | EASE | No test result. The split has 94,756 candidates. The [EASE limit](../config/acceptance.json) is 30,000 works. |
| `goodreads` | EASE | No test result. The split has 94,923 candidates. The same limit applies. |
| `open` | SANSA | The resumable 30-trial search stores completed trials in its journal. See the `open` scoreboard for test coverage. |
| `goodreads` | SANSA | No test result. The public records contain no completed test or peak-memory measurement. |
| `goodreads` | SASRec | The [track table](../SCOREBOARD.md#goodreads) gives the test seed count. M1 requires three distinct seeds. |

Fix the best settings before opening the test histories. Use `pustak evaluate` for baseline tests. Fit those settings on the full training set. Record the tuning run id in each test run. Use the same model, track, split digest and winning parameters. Record each seed separately. Repeat neural evaluations with distinct seeds.

During evaluation, models receive the split rows for the readers they score. SASRec uses each reader's fold-in events in time order. The order of work ids in a sparse matrix does not define the sequence. Holdout works supply the answers for scoring.

Before you [build the scoreboard](#build-the-scoreboard), locate the finished `measurements/runs/<id>/run.json` for each test. Check for `kind` equal to `eval`, the track under test, the expected model, and `config.part` equal to `test`. Its `config.tune_run` must name the matching validation run. The track table reports the evaluation id. The `per_user.parquet` file in that run supplies the paired scores.

For each reader, calculate recall and normalized discounted cumulative gain (NDCG) at the published cutoffs. At cutoff `k`, a hit is an eligible holdout work among the first `k` picks. Let `relevant` be the number of eligible holdout works for that reader and test subset. **Recall is `hits / min(k, relevant)`.** NDCG gives more weight to hits near the top. Average each reader's scores across seeds. Give each reader equal weight in the model mean.

At the longer cutoff, report catalogue coverage, the Gini coefficient of pick counts, mean popularity and long-tail share. Long-tail share counts picks outside the most popular group of works. Report novelty as the mean information content of the picks' popularity probabilities, in bits. Report diversity as the mean cosine distance between pairs of picks. Use the same reference vectors for every model.

For each track and test subset, select the eligible tuned baseline with the highest mean NDCG at the comparison cutoff. Match scores by reader id. Both models must cover the same readers and use the same split digest. Subtract the baseline score from the model score for each reader. Resample these paired differences with replacement and a fixed seed. Report the mean difference and its bootstrap percentile interval.

For each comparison, calculate a two-sided probability from the shares of bootstrap means on either side of zero, including ties on each side. Apply the Holm correction across comparisons on each track. The reference row compares the baseline with itself. The hybrid and cold-item acceptance rules use the lower limit of the paired interval.

Publish the gems and variety curves with accuracy, long-tail share and diversity. For mood search, use the shared book vectors and the query judgements. Install the site dependencies with `npm ci` in `site/`. Use Node.js with native TypeScript support. From the repository root, build and evaluate the `q3` student.

```sh
uv run pustak query --variant q3 --vectors mood --build --eval
```

Before training the student tokenizer or token table, `q3` reserves the subject and handwritten evaluation phrases and their relevant books. It rejects training text that contains a reserved phrase after normalisation. For English queries with “set in”, it also reserves the base subject. The student trains against fixed book vectors. The holdout applies to student training examples, including the books used as negatives.

Report recall and NDCG for subject and judged handwritten queries in English, Nepali and Hindi. Keep the track's split-derived judgements. Evaluate with an empty profile so every catalogue book can compete. Python calls `site/scripts/encode-mood.mjs` through Node.js. The script uses the site's tokenizer and pooling code on the exported student tables. Python applies the worker's projection and normalisation to the student and teacher query vectors. It scores the packed int8 book rows in coordinate order and multiplies each dot product by its float16 row scale. Lower catalogue ids win ties. A zero query encoding or projection gives no matches and contributes zero to that encoder's retrieval metrics. With PCA, the `_full` metrics use packed book rows in the original width.

For session feedback, give each policy the same readers, candidate lists and fixed offsets. Each offset is the book's fused score standardized across the reader's shortlist. The no-update policy uses the offset alone. The greedy policy adds the estimated mean correction. Thompson sampling adds a sampled correction. Both update policies start with a zero-mean prior and learn from the full feedback reward. A pick in the reader's holdout earns positive feedback. Other picks earn negative feedback. Hide each pick after showing it. Report the share of readers with a hit by each measured step.

## Acceptance rules

The [acceptance file](../config/acceptance.json) gives the exact cutoffs, budgets, limits and comparison rules. Measured results belong in `SCOREBOARD.md`.

| Id | Rule |
| --- | --- |
| M1 | On each track, compare the tuned hybrid with the best eligible tuned baseline on test NDCG. The paired interval must lie above zero. |
| M2 | On cold works in each track, compare recall for the tuned fine-tuned text model with recall for the tuned base model. The paired interval must lie above zero. |
| M3 | On each track, compare the gems control at its maximum and minimum settings. Check the minimum increase in long-tail share and the maximum relative NDCG loss. |
| M4 | On the evaluation default track, check how much of the teacher's recall the shipped query encoder retains on English subject queries. Report recall for Nepali and Hindi subject queries and for handwritten queries in each language. |
| M5 | At the specified session length, Thompson sampling must reach or exceed the no-update hit rate on each track. Include the greedy result. |
| M6 | Check each split digest against the track registry. Each baseline and candidate test run must identify a matching tuning run. Check validation readers, completed trials, the trial budget and any empty search space. |
| S1 | Check compressed home page HTML, CSS and JavaScript together. Check fonts separately. Exclude images. The page must make no model requests before interaction. |
| S2 | Run mobile Lighthouse on `/`, `/book/`, `/map/` and `/how/`. Check performance, SEO, accessibility and best practices for each page. |
| S3a | Import the specified example library. Check the time to first picks with a cold cache and with a warm cache. |
| S3b | Check the time to full-quality picks with a warm cache. Record the cold time. |
| S4 | Check how long a vibe query takes after the encoder loads. |
| S5 | Check the largest build file, largest model part, file count and total bytes. Omit `route`, `routes`, `custom_domain` and `run_worker_first` from the site configuration. Keep model files out of the Git index. |
| S6 | Check the request log during import, recommendations, map use and query search. Allow only the configured cover and redirect hosts, and Wikipedia on a book page. With external requests off, the browser must contact no third-party hosts. |
| S7 | After a visit, the scripted session must work offline. |
| S8 | Measure both sites with the same script on the same host and UTC day. Pass the same anonymous comparison label (for example, `--pair pair-1`) to both invocations of `site/tests/measure.mjs`. Use a new label when changing machines. Pustak must use fewer first-load bytes and take less time to give the first recommendation. |
| R1 | Save evidence that fine-tuning finishes within the notebook time limit on the specified free runtime. Also save evidence that quickstart finishes on its specified free runtime. |
| R2 | Save evidence of a working Deploy button copy. If deployment fails, record the failure and give the manual procedure in the README. |
| R3 | Check metric claims in the configured documents, cards, deck sources and site data against the report or run metrics at the published precision. Review claims the script cannot read. |

For import and query timings, use Chromium on a fixed measurement host. Apply the specified processor and network settings and record them in the run. For Lighthouse, use the standard mobile preset.

Free-runtime verification is pending for the Colab notebooks. R1 needs completed quickstart output on a free CPU runtime and fine-tuning output on a free T4. Save the runtime type and elapsed time with the outputs under `measurements/*_colab/`. Button deployment verification is pending. Save the working copy or the observed failure under `measurements/*_deploy-button/`.

## Build the scoreboard

From the repository root, run this command.

```sh
uv run pustak scoreboard --check --report SCOREBOARD.md
```

The repository stores every run record. It does not store `per_user.parquet` for `goodreads` runs, because those scores derive from the UCSD Goodreads data. The paired `goodreads` tests need those files from the build host or from a private backup. Without them, the `goodreads` M1 check reports missing evidence.

Use `--runs DIR` to read another run directory. Use `--acceptance FILE` to read rules from another acceptance file. The repository rules are in [`config/acceptance.json`](../config/acceptance.json). Use `--report FILE` to choose where to write the scoreboard. Omit `--report` to print it.

For each model, track, part, subset and seed, the tables use the latest finished evaluation. Each model row gives the seed count and run ids. The query table also distinguishes PCA width, vector content hash and quantisation. M4 reads the shared mood configuration from the latest successful site export. For each required query set, it uses the latest record on the evaluation track with the exported variant, mood vector source and hash, PCA width and quantisation. The record must identify the encoder as shipped. Missing export evidence or a missing matching measurement fails M4. The report lists incomplete query records separately with their run ids and missing fields.

M4 uses `default_track` from the acceptance file if present. Otherwise it uses the first track in `tracks`. The evaluation configuration for 18 December 2026 selects `open`. Read the [M4 decision](../SCOREBOARD.md#targets) after exporting and measuring the shared configuration. The website reads its default from `/models/manifest.json`. The deployed `goodreads` entry has `default` set to `true`.

The comparisons exclude runs marked `historical`. The tuning table uses the latest tuning run for each model and track. The protocol check covers all applicable finished runs. Each test run needs its own matching tuning evidence.

Read the target lines at the end. Each failure gives its scope and the evidence that decides it. Missing evidence fails the target. To record a deferral, put the target id and a nonempty reason in `config/deferred.json`, as a JSON object mapping ids to reasons. The command succeeds when each target passes or has a recorded deferral. Check each deferred line before citing the summary.

Targets may only become stricter. Keep the original floor in `tests/fixtures/acceptance-floor.json`. Record the reason for each change here and in the project ledger. Regenerate the report after changing the runs or the rules.
