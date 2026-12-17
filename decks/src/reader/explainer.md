# How a book finds its reader

Prashansa Tuladhar | December 2026

## How a book finds its reader

**New to this?** Mira is a fictional reader. She wants a book for tonight. She can show Pustak a shelf of books that she knows.

**For engineers.** Python prepares a catalogue and model files for release. The browser uses those files and Mira's local profile to rank books.

## Five books in, what comes next?

**New to this?** Mira likes *Jane Eyre* and *Persuasion*. She read Parijat's *Blue Mimosa* in English translation. Her shelf also has *The Hobbit*, a fantasy novel, and *Cosmos*, a science book.

**For engineers.** Match each edition to a catalogue work. Check the title and author if the import gives an uncertain match. A wrong match changes the input to the scorer.

## Follow a pick

**New to this?** Start with a book on Mira's shelf. Follow its link to a pick. Then ask how to test that pick.

**For engineers.** Keep track of the data at each stage. Training uses training readers. Evaluation uses a frozen test set. The website uses the current reader's profile.

## What makes readers stop?

**New to this?** A list of familiar hits gives Mira little to explore. A reason can help her decide whether to open a book. An account form can stop her before she reaches the list.

**For engineers.** The landscape review records concerns about popularity, missing reasons, data sale and sign-up requirements. These concerns motivate the design. Their frequency requires a separate measurement.

## The wait before the first pick

**New to this?** A page can open before it has a book to show. Count the wait until the first recommendation appears.

**For engineers.** Compare the reference time of {{sb:reference.ttfr_ms}} ms with the Pustak time of {{sb:site.s8.ttfr_ms}} ms. The same-day script measures elapsed time. It includes startup, transfer and processing.

## What can connect two books?

**New to this?** A book may appear because many people read it. It may share readers with *Persuasion*. Its description may also match a book on Mira's shelf.

**For engineers.** The collaborative term uses work neighbours. The content term uses text vectors. The selected track supplies the popularity prior.

## Turn a shelf into a row

**New to this?** Read across Mira's row. Each column names a book. A cell can show a like or a read. An empty cell means there is no record.

**For engineers.** Store observed reader and work pairs. Keep the difference between missing feedback and negative feedback when you build the known part of a test profile.

## How co-reading gets a weight

**New to this?** When readers choose a pair of books, the model gets evidence of a link. Several books on Mira's shelf can link to the same candidate.

**For engineers.** For each known work, multiply the profile weight by the item-item weight for the candidate. Add the contributions to form the collaborative term.

## Give a book a place in space

**New to this?** Think of a short phrase about *Cosmos*, such as “stars and planets.” An encoder reads the words and returns a list of numbers. The scorer can compare such lists.

**For engineers.** Use the same encoder for the work vectors that you compare. After a change to the weights, create a new set of vectors.

## Find nearby books on the map

**New to this?** Open a point near a group of books. Read the title and description. Look for a subject that the books share.

**For engineers.** The site loads map coordinates and cluster labels on demand. The map compresses the vector space onto a flat page. Some distances change in this projection.

## Teach the encoder from shelves

**New to this?** Books can share readers even when their descriptions use different words. Pairs from training shelves help the encoder learn this relation.

**For engineers.** Compare the base and fine-tuned encoders on hidden cold works. Keep the full candidate set fixed. Use the lower limit of the paired recall difference for the acceptance check.

## What goes into one score?

**New to this?** A book can gain points from reading links, a text match and its popularity. The site combines these parts before it shows Mira a list.

**For engineers.** Weight each term and add the terms for each candidate. Mask works in the profile. Apply the variety control when you select the final list.

## Why did this book appear?

**New to this?** Suppose *Jane Eyre* and *Persuasion* both help *Emma* reach the list. Mira can see *Persuasion* in the reason. This is a fictional example.

**For engineers.** Trace the named work to its contribution in the score. Use a live result to check an actual reason. The example makes no claim about the rank of *Emma*.

## Two ways to change a list

**New to this?** Move gems to change how often familiar titles appear. Move variety to change how similar the picks are to each other.

**For engineers.** Read each curve along its own control axis. Hold the other control fixed. Tail share measures exposure to less popular works. Diversity uses distances between picks.

## What a thumb changes

**New to this?** A thumb gives the site feedback about a pick. It can use the vote to change the next list. It can also try a book with an uncertain fit.

**For engineers.** The session rule uses projected item features. Greedy selection uses the current reward estimate. Thompson sampling draws plausible parameters and chooses a work with those parameters.

## Does exploration help here?

**New to this?** The test simulates a vote for a pick that appears in a reader's hidden books. Read all the bars. The greedy rule can match the rule that explores.

**For engineers.** Compare no update, greedy and Thompson at the same checkpoint on each track. The result summary is “{{sb:m5.finding}}”. A simulated hit measures a match to the holdout.

## What loads when?

**New to this?** The page opens first. A title search loads an index. An import starts scoring. A mood search loads another file when it needs to read your words.

**For engineers.** The short vectors and popularity prior produce a complete first list. The scorer then requests full vectors, scales and neighbour rows. It replaces the complete list in one step.

## Which details stay here?

**New to this?** Your library, mood text and votes stay on your device. Optional covers and summaries make external requests. Turn on **No external requests** to disable both.

**For engineers.** The import worker drops reviews and private notes. IndexedDB holds the profile and settings. The browser uses memory if storage is blocked. A cover request sends an id. A summary request sends an article title.

## Compare speed on the same day

**New to this?** Compare the time cards in milliseconds. Then compare the download cards in kilobytes. The first download and the first pick measure different parts of the visit.

**For engineers.** Use the same script, host and day for the reference comparison. The separate cold-import result is {{sb:site.s3a.cold_ms}} ms. That test uses a fixed library and network preset.

## Give each model the same test

**New to this?** Cover part of a new reader's shelf. Give each method the same visible books. Check whether the method finds hidden likes near the top.

**For engineers.** Split by reader and use validation readers for tuning. Freeze the selected parameters before the test. Check the split digest and candidate set for each method.

## Where did the hidden books rank?

**New to this?** Read one row at a time. A hidden like near the top earns more credit. The last column gives an interval for the difference between the methods.

**For engineers.** Compare the hybrid with the best listed tuned baseline for each track. Average seeds within reader. Sample paired reader differences to estimate the gain interval. Check its lower limit.

## Where the evidence stops

**New to this?** The scoreboard reports “{{sb:acceptance.short_status}}”. A deferred check still needs evidence. Read the reason beside the target.

**For engineers.** Inspect the target lines for scope, missing evidence and deferrals. A successful command can include a recorded deferral. The current ranking test uses a fixed candidate set.

## Where the books come from

**New to this?** Open Library supplies work records. Wikidata adds facts about books. Ratings and reading lists supply evidence about what people read together.

**For engineers.** Open Library requests CC0 contributions. Some descriptions retain publisher rights. Wikidata uses CC0. goodbooks-10k uses CC BY-SA 4.0. UCSD restricts academic data use and asks users to keep the data local.

## One shelf, two versions

**New to this?** Both versions know the same books. They learn from different reading records. Mira can change the version and keep her matched shelf.

**For engineers.** Reuse work ids and lookup tables when switching versions. Discard the old model buffers and scores. The Goodreads derived files have research and personal, non-commercial release terms. The status of trained weights under the source terms remains unsettled.

## Try Mira's shelf

**New to this?** Find *Jane Eyre*, *Persuasion*, *Blue Mimosa*, *The Hobbit*, and *Cosmos*. Check the matches. Open a pick and find the shelf book in its reason.

**For engineers.** Import resolves ids before it tries title and author. Review uncertain rows. Check the result after the full list replaces the first list.

## Make your own copy

**New to this?** Open the notebook and run the quickstart. Choose the open version for a build that uses shareable training data. Follow the README to publish your copy.

**For engineers.** Fine-tune the encoder, rebuild vectors and export matching model files. Build the site and run its checks. Use the Deploy button or the documented manual steps.

## What to take home

**New to this?** Choose a shelf book. Find a pick it helped. Read the reason and decide whether you want to open the book.

**For engineers.** Trace the inputs to the score. Check the run behind a quality claim. Verify the network behaviour with optional external requests off.

## Read the metrics

**New to this?** Recall asks whether the list found hidden likes. NDCG gives extra credit for hits near the top. Tail share asks how often less popular works appear.

**For engineers.** Recall uses the smaller of the cutoff and the holdout size as its denominator. NDCG divides discounted gain by ideal gain. Diversity measures the mean separation of list items with fixed reference vectors.

## Keep test answers hidden

**New to this?** Keep test readers separate from training readers. Hide some of their books. A cold work also has its reading history removed from training.

**For engineers.** Apply the time cut before merging repeated reader-work pairs. Remove cold works from training baskets and fold-in. If the open order check fails, use the seeded fallback and state its time limit.

## Files the browser reads

**New to this?** A manifest lists files for a release. The browser can use this list to get the parts it needs for a shelf, a search or a map.

**For engineers.** Pin the manifest and version for each request. Check part length and digest. After a digest failure, refresh the manifest and retry once. Keep the last complete list if the retry fails.

## Size limits for the site

**New to this?** A size budget sets a limit for a file or a group of files. Compare the measured download with the limit for that group.

**For engineers.** Measure compressed home code and fonts separately. Check per-file, per-model-part, total byte and file count limits on the built site. Keep budget values separate from observations.

## How the bandit chooses

**New to this?** A greedy rule chooses the book with the best current estimate. A rule that explores can try a book with less certain evidence.

**For engineers.** A linear rule scores item features with a weight vector. Thompson sampling draws the weights before scoring. Compare the resulting picks with greedy selection and a fixed list.

## Read the model cards

**New to this?** The model card names the training sources and gives use conditions. Open the card for the version you plan to use.

**For engineers.** Use the manifest to find the card and source runs. Check data, derived files and code under their respective terms. Keep UCSD source records and mappings local.

## Words used in this talk

**New to this?** A work groups editions of a book. A profile records matched works and feedback. A candidate is a work the scorer can consider.

**For engineers.** Fold-in is the known part of an evaluation shelf. The holdout contains eligible hidden positives. A baseline is a comparison method that uses the same test setup.
