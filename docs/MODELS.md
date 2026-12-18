# Model description

Pustak scores each candidate book from the reader's shelf, a set of book vectors and catalogue popularity. For a shelf with positive feedback, the hybrid score for candidate `i` is

`score(i) = w_cf * z(cf(i)) + w_txt * z(text(i)) + w_pop * z(pop(i))`, then the hidden gems re-ranking below.

Each `z` is a separate z-score across the candidate set. The model subtracts the component mean and divides by its standard deviation. A constant component contributes zero. After scoring, the model excludes every book on the reader's shelf. The highest score comes first. The lower catalogue id wins a tie.

## Shelf weights

Each shelf book `j` has a profile weight `p(j)`. The `weights` setting selects the rule.

| Mode | Effect on the score |
| --- | --- |
| `rating` | A negative shelf entry or the lowest rating gives a negative weight. Higher ratings give positive weights that increase with the rating. |
| `binary` | Each entry at or above `min_weight` gets the same unit weight. Entries below the threshold contribute zero. They still count as shelf books when the model excludes candidates. |

If the shelf has no positive weight, the model normally ranks books by catalogue popularity. A binary profile with only the collaborative component active gives all eligible books the same score in this case.

## Score components

**Collaborative filtering (CF).** The neighbour matrix `S` has a row for each source book `j`. The entry `S(j,i)` gives the strength of its link to candidate `i`. RP3beta derives links from reading paths through shared readers and discounts popular destinations. The hybrid keeps up to `k_neigh` of the strongest links in each row. It then applies `min_support`. A link must have enough training readers with entries for both books. Training baskets also count as rows in this check. The lowest support setting keeps all stored links. Validation selects the threshold. The shelf contributes `cf(i) = sum_j p(j) * S(j,i)`.

**Text similarity.** Let `v(j)` be the unit vector for book `j` at the selected prefix width. The reader vector is `r = normalize(sum_j p(j) * v(j))`. The text score is `text(i) = dot(r, v(i))`. A book can receive a text score even if it has no collaborative link to the shelf.

**Popularity and hidden gems.** The model sums catalogue counts for ratings, read logs and lists. The `goodreads` track also includes the UCSD count. The popularity component is `pop(i) = log1p(total_count(i))`. The hidden gems control re-ranks the 200 best unseen works. Within that pool, `score = B - gems * (w_gems / 0.25) * (R / D) * (P - C)`. `B` is the score at the Familiar end. `P` is the standardised log popularity and `C` is its midrange in the pool. `R` is the score range of the pool and `D` is the interquartile range of `P`. When `gems` or `w_gems` is 0, the scores do not change. On validation, the model tests `w_gems` from 0.02 to 4 in increasing steps. It selects the smallest value that gives a positive long-tail share at least twice the starting share at full gems. If none qualifies, it uses the largest value.

The [hybrid tuning space](../config/tuning/pustak-hybrid.toml) sets ranges for `w_cf`, `w_txt` and `w_pop`. It lists choices for `cf` (`rp3beta`, `sansa` or `ease`), `k_neigh`, `min_support`, `dim`, `weights` and `min_weight`. Each track selects its settings on validation before test scoring. SASRec is a sequential baseline on `goodreads`. During evaluation it uses the split rows to read each reader's fold-in events in time order. See [Evaluation](EVALUATION.md#tune-and-measure).

## Variety and explanations

The variety control uses maximal marginal relevance (MMR) to reorder a shortlist of the highest fused scores. It keeps the first pick. For each remaining book, it finds the largest cosine similarity to any book already picked. It then selects the book with the highest value of `relevance_weight * z_shortlist(score) - similarity_weight * largest_similarity`. Raising variety reduces the relevance weight and increases the similarity weight. This lets a book with a different text vector move up the list.

Each explanation names the shelf book and the component that helped a pick. For CF, the source term is `p(j) * S(j,i)`. For text, it is `p(j) * dot(v(j), v(i))`. For each component, the model divides the positive source terms by the standard deviation of their summed scores across candidates. It multiplies by the component weight and shows the largest contributions first. Popularity applies to the candidate as a whole. A pick link carries its reason in the URL fragment for the book page to display locally.

## Book text encoder

The base sentence encoder turns the catalogue text for each work into a vector. The default base is `bekko`. Training uses the open track's validation choice between `bekko` and `granite` when that choice is available.

Contrastive fine-tuning uses pairs of books that a training reader rated highly. It also uses pairs from eligible training baskets. A list about a subject supplies subject pairs through its basket. The sampler excludes cold books and limits pairs from each row. When it samples from a large row, it favours less popular books. The training loss brings each paired book closer to its partner and uses other books in the batch as negatives.

The Matryoshka loss trains the full vector and shorter prefixes on the same ranking task. A prefix uses the leading coordinates of the vector. The `dim` setting selects a prefix width from the hybrid tuning space. The scorer restores the stored book vector with its row scale, takes the prefix and normalizes it before comparison.

## Session feedback

The bandit uses linear Thompson sampling. It centers each book vector on the catalogue mean and projects it onto principal components to get the `pca64` feature vector `x(i)`. At the start of a session, it standardizes the fused scores across the reader's shortlist. Each book keeps that value as its fixed offset.

On each turn, the bandit draws a feature weight vector `theta` from its current distribution. It selects the highest unseen book by `session_score(i) = offset(i) + dot(x(i), theta)`. The initial distribution has zero mean. After each pick, the bandit updates the feature weights with the book's features and the full feedback reward. The same update can then affect other books with similar features.

## Mood search

Recommendations use each version's own book vectors. Mood search uses one set of book vectors for both versions. A separate `bekko` sentence encoder, fine-tuned for short topic phrases, supplies the mood book vectors. This encoder also acts as the teacher for a static query encoder. The [scoreboard](../SCOREBOARD.md#queries) reports query recall.

The ridge regression variant encodes title fragments, titles, subjects, genres and catalogue texts with both encoders. It fits a linear map from pooled static vectors to the teacher's directions and applies it to the token rows. It prunes the vocabulary by catalogue token frequency. It gives preference to eligible Latin and Devanagari tokens and keeps required tokenizer entries. For byte pair encoding (BPE), it keeps character and byte tokens. It keeps a merged token only if its parent tokens fit, and preserves the order of the retained merges.

The `q3` student trains its own character BPE tokenizer and mean-pooled token table. Before sampling text, it reserves the subject and handwritten evaluation phrases and all their relevant book ids. It excludes training phrases that contain a reserved phrase after normalisation. It also reserves the base subject of English location queries. Training uses short topics, title fragments and words from the remaining texts. It fits the teacher's directions before and after projection. Its ranking loss also uses relevant training books and the teacher's scores for books in the batch. The book vectors stay fixed.

The build fits principal component analysis (PCA) on unit mood book vectors. It uses a fixed seed and a sample of at most 50,000 books. The default keeps 128 components. The build projects and normalizes each book vector. It stores each row as int8 coordinates with a float16 scale.

For a mood phrase, the browser tokenizes the text and skips unknown tokens. It restores each known token row, applies any token weight and averages the rows. It normalizes the result, subtracts the PCA mean, applies the components and normalizes again. A zero vector gives no matches. For each eligible book, the query Worker computes the dot product with its int8 row and applies its scale. The Worker excludes books in the profile. Lower catalogue ids win ties. A manifest without `mood` uses the selected version's encoder and scorer.

Build and evaluate the student with `pustak query --variant q3 --vectors mood --build --eval`. Python calls the site encoder through Node.js for student queries. It compares student and teacher queries against the same packed book rows. See the [evaluation procedure](EVALUATION.md#tune-and-measure).

## Taste map

The map places each book at a point on a plane. The build first reduces the book vectors with principal component analysis (PCA). It compares a layout from the leading principal components with a UMAP layout that uses cosine distance. It selects the layout with the higher trustworthiness score. This score checks whether nearby points on the map are also neighbours in the book vector space.

Mini-batch k-means groups the scaled map coordinates. Within each cluster, the build counts how many books have each genre or subject. It selects a frequent, short term for the label and places it at the cluster center. It skips generic terms, leading terms from other clusters and opening words already in use. If no term qualifies, the cluster gets a group number.
