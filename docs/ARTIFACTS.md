# Site file format, schema 1

Use `/models/manifest.json` as the entry point. Resolve each `path` relative to
`/models/`. Keep one manifest and one selected version for each scoring request.
The catalogue ids are integers from zero through `catalogue.n - 1`.

## File identity

Compute SHA-256 over all file bytes, including any header. Use the first ten
lowercase hexadecimal digits in the file name. Use all 64 digits to check the
download. For example, a vector part has the name `open/vec.<hash>.0.bin`.
Part numbers start at zero. Except for the manifest, all site model files
have a hash in their name.

The writer targets 16 MiB for large row tables. It keeps complete rows together
and limits each file to 20 MiB, including its header. Fixed row groups, key
buckets, small tables and final parts can take less than 8 MiB. A fixed group
that exceeds the limit stops the export. Use the manifest to locate a row.
Byte counts refer to file contents before HTTP transfer compression.

## Manifest and release lock

The manifest is a UTF-8 JSON object. The exporter sorts object keys, uses `,`
and `:` without added spaces, and writes Unicode characters directly. It writes
no BOM or final newline. Exporter-generated JSON uses this encoding. The
tokenizer and T1 query metadata retain the exact bytes from the encoder build.

| Field | Type and meaning |
| --- | --- |
| `schema` | Integer `1` |
| `built` | ISO 8601 date and time with a UTC offset |
| `catalogue.n` | Number of catalogue rows |
| `catalogue.files` | Array of shared file records. Read the group from the base name before the first dot. |
| `versions` | Object keyed by `open` or `goodreads`. Only available versions appear. |
| `versions[t].default` | Boolean. Exactly one version has `true`. |
| `versions[t].dim` | Integer width of the stored full vector |
| `versions[t].params` | Hybrid settings. `cf` is the CF model name and `dim` and `k_neigh` are integers. `w_cf`, `w_txt`, `w_pop` and optional `w_gems` are numbers. A missing `w_gems` means zero. Use `params.dim` coordinates for full-pass fusion. |
| `versions[t].params.weights` | Profile weight mode for CF and text. Values are `rating` and `binary`. The default is `rating` if the field is absent. |
| `versions[t].params.min_weight` | Inclusive split weight threshold in `binary` mode. Values are 2, 3 and 4. The default is 2 if the field is absent. |
| `versions[t].params.prior_prec` | Optional positive precision of the zero-mean session prior. Defaults to 1. |
| `versions[t].params.noise` | Optional positive observation standard deviation for session feedback. Defaults to 1. |
| `versions[t].pop_max` | Maximum unscaled log popularity for this version |
| `versions[t].files` | Object mapping group names to arrays of file records. Groups are `vec64`, `vec`, `vecscale`, `cf`, `pop`, `map`, optional `map_png`, `pca64`, and `clusters`. A version has `query` only when the manifest has no `mood`. |
| `versions[t].runs` | Array of source run id strings |
| `versions[t].card` | Model card URL string |
| `mood` | Optional object for the shared mood search space. Both versions use it when present. |
| `mood.dim` | Integer width of the stored mood rows. It equals `mood.pca_dims`, or the query encoder width when `mood.pca_dims` is zero. |
| `mood.pca_dims` | Integer number of PCA components. Zero selects rows in the original space. |
| `mood.variant` | Query encoder variant. `t1` selects the packed transformer. Static variants include `q1-40k`, `q3` and `q4`. |
| `mood.quantization` | `int8-float16` for int8 book rows with one float16 scale per row. |
| `mood.vector_sha256` | SHA-256 over the input array's shape, dtype and vector bytes in C order. |
| `mood.runs` | Array of source run id strings |
| `mood.files` | Object mapping group names to arrays of file records. Groups are `query`, `moodpca` (when `pca_dims` is nonzero), `moodvec` and `moodscale`. All paths start with `shared/query/`. |
| `reader` | Optional shared edition map described in the Reader section. |
| `previous` | Optional array of file records kept for readers of the previous release |

Use a positive rating as the split weight. For unrated books, use 4 for `read`,
3 for `current`, 2 for `to_read` and -1 for `dnf`. In `rating` mode, split
values `[-1,1,2,3,4,5]` give profile weights `[-1,-1,0.2,0.4,0.8,1]`.
In `binary` mode, use 1 at or above `min_weight` and 0 below it. Both modes
exclude every profile book from the recommendations.

Each file record has `path` (relative path string with `/` separators), `bytes`
(integer) and `sha256` (lowercase hex string). Catalogue, description, full search,
full vector, mood row and CF parts also have integer `start` and `rows`. They cover ids
from `start` through `start + rows - 1`. Id maps have integer `bucket` and
decimal strings `first` and `last` for their inclusive key range.

This schema example shows one record. The short array examples omit the other
files. Here `H` represents a full hash and `h` represents its ten-digit prefix.

```json
{
  "schema":1,
  "built":"2026-12-17T00:00:00+00:00",
  "catalogue":{"n":1,"files":[{"path":"shared/catalogue.h.0.json","bytes":43,"sha256":"H","start":0,"rows":1}]},
  "versions":{"open":{"default":true,"dim":384,"params":{"cf":"rp3beta","dim":256,"k_neigh":20,"weights":"binary","min_weight":2,"w_cf":0.5,"w_txt":0.4,"w_pop":0.1},"pop_max":3.2,"files":{"vec":[{"path":"open/vec.h.0.bin","sha256":"H","bytes":416,"start":0,"rows":1}]},"runs":["example-run"],"card":"models/cards/encoder-open.md"}},
  "previous":[]
}
```

`site/models.lock.json` contains the release tag and an array of all files
needed for that deployment. Include the manifest itself and the files in
`previous`. Each file has its path relative to the model root, byte count,
full digest and download URL. In the asset name replace each `/` with `__`.
The URL ends in `/releases/download/<encoded tag>/<asset name>`. Upload the exact
bytes that the lock describes. The build checks the digest before using a local copy.

```json
{"release":"site-models-20261217","files":[{"path":"shared/catalogue.h.0.json","url":"https://github.com/Prasha0x0/reads.prashansa.com.np/releases/download/site-models-20261217/shared__catalogue.h.0.json","bytes":43,"sha256":"H"}]}
```

## Reader

When a release includes at least one edition, `reader.schema` is `1`,
`reader.runs` lists the build run IDs and `reader.books` maps catalogue work
keys such as `OL1W` to file records. Each record contains `path`, `bytes`,
`sha256`, the edition `title` and the integer OPF word count `words`.
Each path has the form `shared/reader/book.<hash10>.json`. Both model tracks
use the same record. Look up the catalogue row's work key to find an edition.
An absent `reader` field means the release offers no editions.

A book is a single compact UTF-8 JSON object of at most 1,048,576 bytes.
Verify the file bytes and SHA-256 after HTTP transfer decoding. Render run
strings as text nodes. The edition object has the following fields.

| Field | Meaning |
| --- | --- |
| `schema`, `work` | Integer `1` and the catalogue work key |
| `title`, `authors`, `language` | OPF title, ordered array of author names and language tag |
| `source.name`, `source.url` | `Standard Ebooks` and the canonical edition URL |
| `source.repo`, `source.commit` | Repository name under `standardebooks` and full pinned Git commit SHA |
| `source.license` | `CC0 1.0 for Standard Ebooks contributions; the underlying text is in the public domain in the United States` |
| `chapters` | Spine-ordered array of objects containing string `id`, string `title` and array `blocks` |
| `end.colophon`, `end.uncopyright` | Separate arrays of blocks containing edition credits and rights text |

Each block has `t` and `runs`. For `h2`, `h3`, `p` and `quote`, `runs` is an
ordered array of objects with a text string `s`. Optional flags `i`, `b`
and `sc` have the value `true` and indicate italics, bold and small caps.
For `verse`, `runs` is an array of lines, each an array of those same runs.
For `hr`, `runs` is empty.

`pustak reader select` inventories the public GitHub repositories and writes
decisions and commit pins to `data/proc/reader-editions.parquet`. Fetch reads
those pins. Build reads the pinned Git objects offline. It processes admitted
editions in descending catalogue popularity and measures the serialized size
of each complete edition against the 60,000,000-byte collection budget.

## Binary header

All `.bin` files start with these 32 bytes. All multibyte numbers in the
header and payload use little-endian order. Floating point numbers use IEEE
754. Use `DataView` for fields that may start at an odd byte address.

| Offset | Bytes | Field |
| ---: | ---: | --- |
| 0 | 8 | ASCII `PUSTAK01` |
| 8 | 2 | Unsigned kind code |
| 10 | 2 | Unsigned primary dtype code |
| 12 | 4 | Unsigned row count `R` in this file |
| 16 | 4 | Unsigned column count `C` |
| 20 | 12 | Zero bytes |
| 32 | variable | Payload |

| Group or role | Kind | Dtype | `C` | Payload in byte order |
| --- | ---: | ---: | --- |
| `vec` | 1 | 1 | Full dimension | `R*C` signed int8 coordinates, row by row |
| `vecscale` | 2 | 2 | 1 | `R` float16 scales in global id order |
| `vec64` | 3 | 1 | 64 | `64*R` int8 coordinates, then `R` float16 scales |
| `cf` | 4 | 6 | Global catalogue size | Row offsets, row maxima and row records as specified below |
| `isbn` | 5 | 7 | 2 | `R` uint64 keys, then `R` uint32 work ids |
| `gr` | 6 | 7 | 2 | Same layout as `isbn` |
| `pop` | 7 | 3 | 1 | `R` uint16 values in global id order |
| `map` | 8 | 3 | 3 | `R` triples of uint16 in global id order |
| `pca64` | 9 | 4 | Full dimension | `64*C` float32 components by row, then `C` float32 means |
| `emb` | 10 | 1 | Query dimension | `R*C` int8 coordinates, row by row |
| `scale` | 11 | 2 | 1 | `R` float16 scales in global id order |
| `weights` | 12 | 2 | 1 | `R` float16 static token weights, when present |
| `dense` | 10 | 1 | Query dimension | Concatenated T1 int8 matrices in layer order |
| `dense-scale` | 11 | 2 | 1 | One float16 scale per original dense matrix row |
| `norm` | 12 | 2 | 1 | Concatenated T1 float16 norm vectors in evaluation order |
| `moodpca` | 13 | 4 | Query encoder width | `R*C` float32 components by row, then `C` float32 means. `R` is `mood.pca_dims`. |
| `moodvec` | 1 | 1 | `mood.dim` | Same layout as `vec` |
| `moodscale` | 2 | 2 | 1 | Same layout as `vecscale` |

Reject an unknown schema, a wrong magic value, a wrong kind or dtype, a nonzero
reserved byte or a length inconsistent with the declared layout. For fixed
layouts the last value in the table ends at the last byte of the file.

## Vectors, map and prior

`vec.<hash>.<k>.bin` holds consecutive item rows. Use `id - start` as the
local row index. `vecscale.<hash>.bin` has one scale per catalogue id. The
writer divides each float row by `max(abs(row))/127`, rounds to the nearest
integer with even ties, and stores the scale as float16. A zero row has zero
coordinates and zero scale. Multiply the signed integers by the decoded scale.
For cosine scoring, select the required prefix and normalise the row to unit
length. Leave a zero row at zero.

`vec64.<hash>.bin` uses the first 64 **original float coordinates** of each
row. The writer quantises this prefix again and appends its own scales. To
read scale `i`, use file offset `32 + 64*R + 2*i`.

`shared/pop.<hash>.bin` contains the selected version's prior. Take its path
from `versions[t].files.pop`. The open track uses `log1p` of the sum of public
rating, reading-log and list counts. The goodreads track adds its read count
before `log1p`. Multiply the uint16 value by `pop_max/65535`. A zero maximum
gives all zeros. Versions with equal file bytes can share the same path.

`pca64.<hash>.bin` has `R=64`. Subtract the mean vector from the full
dequantised item vector. Take the dot product with each component row to get
the 64 bandit features. For session feedback, standardise the fused scores
over the current top 2,000 candidates, using zero for a constant list. Add
the dot product of the features and sampled session coefficients to this
offset. A thumbs up supplies a response of +1 and a thumbs down supplies -1.

`map.<hash>.bin` stores `[x,y,cluster]` for each work. Both axes range from
0 through 65535. Positive y points up. `clusters.<hash>.json` is an array in
cluster id order. `id` is an integer and `center` is `[x,y]` in map units.
`terms` lists distinct catalogue genres and subjects in descending order of
the number of cluster books carrying each term. Case variants count once per
work. Ties use case-folded text order.

`label` uses one frequent term outside the top three of every other cluster.
Labels use distinct opening words. The exporter shortens a long term on a
word boundary to fit 28 characters. When no term fits, the label uses the
cluster number. Count the work triples with each cluster id to get book counts.

```json
[{"id":0,"label":"River journeys","terms":["River journeys","River journeys in fiction"],"center":[12000,31000]}]
```

`versions[t].files.map_png` contains one record for `<version>/map.<hash>.png`
when present. The exporter draws this 1024 by 1024 grayscale PNG from the same
coordinates and cluster ids as the binary map. Read it as a standard PNG.
Use it when WebGL2 is unavailable. Its hash covers the complete PNG file.

## Collaborative filtering

`cf.<hash>.<k>.bin` contains whole rows for consecutive source works. Neighbour
ids are global. Payload offsets 0 through `4*R - 1` contain `R` uint32 byte
offsets. The next `2*R` bytes contain one float16 maximum per row. Row records
start at file offset `B = 32 + 6*R`. For local row `j`, start at
`B + offsets[j]`. End immediately before the next row, or at EOF for the last
row. Offset zero starts the first record. There is no final offset entry.

Read one uint8 count `m`. Read `m` unsigned LEB128 deltas. Each byte supplies
seven low-order data bits. Bit 7 means another byte follows. Start at shift
zero and increase the shift by seven for each continuation. Start the
accumulated id at zero for each row. Add each delta to get the next global
id. Then read `m` uint8 weights in the same order. The first id can be zero.
Later ids strictly increase.

The writer rounds `255 * weight / original_row_max` to the nearest integer
with even ties. Decode with `byte * stored_row_max / 255`. An empty row has a
single zero count and a zero maximum. Schema 1 requires nonnegative stored
neighbour weights. A negative weight causes an export error.

## Shared catalogue and lookup files

`catalogue.<hash>.<k>.json` contains an array of up to 5,000 rows in global id
order. Part `k` starts at id `5000*k`. Each row has nine entries in this order.

```json
[[0,"OL1W","River","A. Rai",1932,123,"nep",["Rivers"],null]]
```

`id` is an integer. `work`, `title` and `byline` are strings. The byline
starts with the first named catalogue author. It includes the second author
when that person leads another catalogue work. For a work with exactly two
names, an explicit author role for the second person also qualifies. Without
role data, only the lead credit on another work qualifies. A reviewed
`author_en` string or `authors_en` list of one or two names overrides this
selection. A missing credit gives an empty string.

`year` is the earlier of the Wikidata work year and the earliest Open Library
edition year. If only one source supplies a year, use it. If both are missing,
the value is null and the interface omits the year. The field holds a signed
integer for sorting and filtering. Display `-750` as `c. 750 BC`, `800` as
`c. 800`, and years from 1000 onward as ordinary year numbers.

`cover_id` is an integer or null. It identifies the selected cover for the
work. See the [cover selection rule](DATA.md#select-the-catalogue).
`lang` is the first catalogue language code or null. `subjects` has up to five
strings in catalogue order. The last field is the English display title. It is
null when absent or identical to `title`. For example, *The Outsiders (novel)*
gives a null display title when `title` is *The Outsiders*. Cards prefer the
English display title. The book page retains the catalogue title.

`desc.<hash>.<k>.json` maps decimal id strings to cleaned description strings.
Part `k` covers ids `2000*k` through `2000*k + 1999`. An absent key means
there is no description. For example, `{"0":"A journey along the river."}` gives
the description for id zero.

`isbn.<hash>.<p>.bin` uses a two-digit decimal bucket `p`. Take decimal
digits four and five of the ISBN-13, counting from one. For `9780385353311`
use bucket `03`. Keep the whole ISBN, including `978` or `979`, as the binary
key. For `gr.<hash>.<p>.bin`, use the Goodreads book id modulo 64 and pad
the bucket to two digits. Both tables use unsigned keys in ascending
order. Use `BigInt` and `getBigUint64` in JavaScript. Binary search the keys,
then read the id at file offset `32 + 8*R + 4*index`. Empty buckets have no
file. A large bucket has an extra numeric part after the bucket number.
Select its file by the bucket and key range. Compare bounds as integers.

`titlekey.<hash>.json` maps `norm_title(title)|norm_author(first named author)`
to the integer work id. Use `pustak.text` normalisation. The writer also indexes
English title and byline aliases. It omits keys with a missing term and keys
that identify several works. For example, `{"river|a rai":0}` maps the title
and author to id zero.

`search-top5k.<hash>.json` and `search-full.<hash>.<k>.json` contain source
documents for MiniSearch. Each document is `[id,title,byline]`, as in
`[[0,"River","A. Rai"]]`. Search title text includes distinct catalogue and
display titles. The top file has up to 5,000 works in descending public
popularity order. Lower ids win ties. The full files follow catalogue part
boundaries. Create the search index in the search worker. When adding full
documents, use the id to avoid duplicate search results.

`shelves.<hash>.json` contains an array of objects with display strings `title`
and `rule`. `ids` holds up to 24 integer work ids in display order. The optional
`facts` array aligns with `ids` by position. Each fact is a string or null.
`ranked_ids` gives the complete eligible ranking before the exporter selects
distinct authors for the opening places.

| Shelf | Eligibility | Ranking |
| --- | --- | --- |
| Most logged as read, published before 1950 | Catalogue year before 1950 | Open Library already read entries |
| Nepali and South Asian books | The title or first author contains Devanagari, or the subjects match the rule below | Public popularity |
| Popular books published since 2016 | Catalogue year at least 2016 | Open Library reading-log entries |

For the regional shelf, use case-insensitive substring matches on the full
subject list. Accept Nepal, Nepali literature, Hindi literature, Indian
literature, Indian fiction or Kathmandu. Also accept India together with
Fiction, in the same subject or different subjects. The regional fact
identifies the matching subject, subjects or script evidence.

Sort by descending ranking value, then ascending work id. For the opening six,
skip a work if any credited author already appears. Compare normalised author
names and treat missing credits as one group. After six, resume the original
ranking and skip works already displayed. Read the exported `ids` array for
the books and order on a particular shelf.

```json
[{"title":"Nepali and South Asian books","rule":"Books with a Devanagari title or author, or with Nepal, Kathmandu, Nepali, Hindi, Indian literature, Indic literature, or India together with fiction, among their subjects.","ids":[4],"facts":["Subject: Kathmandu Valley"],"ranked_ids":[4]}]
```

## Query encoders

A manifest with `mood` keeps one query encoder for both versions under
`shared/query/`. If `mood` is absent, read the selected version's encoder
under `<version>/query/`. The `query` group contains the metadata and every
file it names. Locate `query.<hash>.json` by its base name. `vocab` and `dim`
give the token table shape. Each role maps to a hashed sibling file name.
Resolve each name against a verified record in the same group.

The tokenizer JSON defines the normaliser, pre-tokenizer and token model.
Pass its document unchanged to the tokenizer loader. The shared encoder
metadata has `"vectors":"mood"`.

### Static query encoder

An absent `encoder_kind` selects a static encoder. For example:

```json
{"vocab":2,"dim":64,"normalize":true,"files":{"tokenizer":"tokenizer.h.json","emb":"emb.h.bin","scale":"scale.h.bin","weights":"weights.h.bin"}}
```

The binary payloads retain the bytes from the encoder build. Skip the
32-byte site header. Encode without added special tokens and drop the
unknown token id. For each remaining token, multiply its signed row by its
scale and optional weight. Take the arithmetic mean over tokens. An empty
sequence gives a zero vector. Apply L2 normalisation to a nonzero vector
when `normalize` is true.

### T1 transformer query encoder

`mood.variant` and `query.encoder_kind` both equal `t1`. `mood.files.query`
contains exactly seven records, all under `shared/query/`. They are
`query.<hash>.json`, `tokenizer.<hash>.json` and the five binary roles
`emb`, `scale`, `dense`, `dense-scale` and `norm`, each named
`<role>.<hash>.bin`. The build writes one wire header in each binary.
Release export checks the files and copies all seven byte for byte.

Let `D = dim`, `H = intermediate` and `L = layers`. `emb` has `vocab`
rows of width `D`. `scale` has one entry per token id. Each layer contributes
four consecutive matrices to `dense`, in the following order.

| Matrix | Original rows | Original columns |
| --- | ---: | ---: |
| Attention `Wqkv` | `3*D` | `D` |
| Attention `Wo` | `D` | `D` |
| MLP `Wi` | `2*H` | `D` |
| MLP `Wo` | `D` | `H` |

Each matrix uses C row order. The `dense` header describes the concatenation
as `L*(4*D + 3*H)` rows of width `D`. Decode each matrix using its original
shape. The `dense-scale` header has `L*(5*D + 2*H)` rows of width one.
Multiply each original matrix row by its corresponding decoded scale.

Read `norm` in this order. First read the embedding LayerNorm gain. For each
layer, read its attention gain if the layer has one, followed by its MLP gain.
Read the final LayerNorm gain last. Each gain contains `D` numbers.
`first_attn_norm` indicates whether layer zero has an attention gain.
Every subsequent layer has one. LayerNorm uses the metadata's `eps`.

Tokenize the content, retain unknown ids, and truncate to `max_length - 2`
tokens. Prepend `cls_id` and append `sep_id`. `max_length` is 64 and includes
both boundary tokens. Metadata also gives `pad_id` and a nullable `unk_id`.
A single query needs no padding. Include the two boundary tokens in attention
and pooling, including for an empty input.

Apply embedding LayerNorm. In each pre-norm layer, divide Q, K and V into
`heads` heads and rotate the two halves of each Q and K head with
`rope_theta`. Apply scaled dot-product attention across the active sequence.
Add its projected output to the residual stream. For the MLP, multiply GELU
of the first `H` outputs of `Wi` by the remaining `H` outputs, project with
`Wo`, and add the residual. Apply final LayerNorm, mean pooling
(`pooling = "mean"`) and L2 normalisation (`normalize = true`).
The encoder output is `D` floats before mood projection.

## Mood search space

The `mood` group holds book rows in a separate text space for free-text mood
search. Both versions use the same files. The rows follow catalogue id order.

`moodpca.<hash>.bin` has `R` components of width `C`, the query encoder
width. The query build fits them on unit mood book vectors with a fixed seed.
To project a vector, subtract the mean, take the dot product with each component
row and apply L2 normalisation. A zero input stays zero. Without `moodpca`,
only apply L2 normalisation.

`moodvec.<hash>.<k>.bin` holds consecutive projected book rows. Each row is
`mood.dim` wide. Use `start` and `rows` from the file record, as for `vec`.
The writer projects each unit book vector, then quantises it as for `vec`.
`moodscale.<hash>.bin` has one float16 scale for each catalogue id.

To search, encode the query with the mood `query` group. Project the vector.
If the result is zero, there is no match. Otherwise take the dot product of
each int8 row with the projected query. Accumulate in coordinate order in
binary64, then multiply by the row's decoded scale. Exclude every profile book
and rank the remaining rows by descending score. Lower ids win ties.

## Browser loading order

1. Render the shell. After interaction, fetch the manifest with `cache:
   "no-store"`. Check each selected file's byte count and full SHA-256.
2. For the first picks, load catalogue part zero, the selected `pop` file
   and `vec64`. For an import, fetch only the id-map buckets and key ranges
   it needs. Try the title map for remaining unmatched rows. Load additional
   catalogue parts to display the selected works.
3. Score the entire first list with the prefix and prior. Then fetch full
   vector parts, full scales and the needed CF source rows. Replace the
   whole list after refinement. Keep one version throughout each pass.
4. Build popular search first. Add the full search documents in the background.
   Fetch a description when its book opens. Read shelves for the home page,
   map and clusters for the map, and PCA for session feedback. On the first
   mood search, load the shared encoder, optional projection and row scales.
   For a nonzero query, verify and score each row part. Keep the best matches
   across parts. Look up their catalogue rows for the same build. Display
   the cover cards in score order. If `mood` is absent, use the selected
   version's query files and pass the vector to the scorer.
5. Cache immutable files by path. A size or digest mismatch, HTTP 404 or HTTP
   410 triggers a manifest refresh. If the release is the same, retry the
   asset once. If it changed, restart the active mood search once with the
   new manifest, including encoding and ranking.

## Build inputs and previous releases

`export_site` takes an optional `runs` object. A track can map to a list of
source run ids, or to an object with `runs`, `params`, `variant` and `card`.
All four fields are optional. With no `params`, the exporter reads the latest
completed hybrid tune. To select the shared query encoder, set `variant` in
the top-level `mood` object.

The shared export uses `artifacts/vectors/mood.npy`. T1 uses the same
`artifacts/query/mood-t1/site/` build for either track. The `q3` and `q4`
variants use `artifacts/query/mood-<track>-<variant>/` for the track of the
selected run. Their `training.json` identifies the training inputs, including
the digest of the evaluation judgements. With PCA, `pca.npz` in the model
directory stores the mean, components and metadata. Its `vector_sha256` must
match the input vectors. Refit the projection if the hash is absent or differs.

Without an explicit mood variant, the exporter uses the latest marked mood
query run with the shipped quantisation, or `SHIPPED_VARIANT` (currently
`t1`) as the fallback. A cited evaluation must match the vector hash and
stored PCA width. A shared export omits `query` from the version groups.
Without a shared mood space, each version uses a marked shipped query run,
or its only query directory. Set the version's `variant` to select among
several candidates.

Set the top-level `default` in the export inputs to choose the version the
site opens. The fallback is `open` when available. In the deployed manifest,
the `goodreads` entry has `default` set to `true`. The 18 December evaluation
uses `open` for M4. See the [evaluation rules](EVALUATION.md#build-the-scoreboard).

With `keep_previous`, the manifest includes files unique to the immediately
preceding manifest. The release lock includes these files so clean deployments
also serve readers of that release. Older files expire after the next export.
