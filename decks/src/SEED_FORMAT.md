# Writing a Pustak deck

A seed is a CommonJS file containing plain data. Save it as `decks/src/seeds/explainer.js` or `decks/src/seeds/roadmap.js`. Use UTF-8.

The library builds a wide PowerPoint presentation with editable text, shapes, diagrams, tables and charts. It adds the presentation metadata, layouts, footer, slide numbers, PowerPoint sections, notes and theme.

## Build and export

Run these commands from `decks/`.

```text
node src/build.js sample
node src/build.js explainer
node src/build.js roadmap
node src/build.js all
```

With no argument, the builder uses `sample`. The `all` command builds every available named seed and reports missing seeds. An individually requested missing seed is an error.

Each output goes to `decks/<name>.pptx`. The build prints the slide count, table pagination notices and text-fit warnings. A validation error identifies the deck, slide and section.

Use the project's `tools/export.py` script with PowerPoint and pywin32 to export the deck on Windows. The export produces the slides PDF, notes PDF and individual PNG renders.

## Complete seed structure

```js
"use strict";

module.exports = {
  title: "Pustak for new developers",
  footer: "Pustak  |  Developer workshop",
  sections: [
    {
      title: "Getting started",
      slides: [
        {
          type: "title",
          title: "Follow one order",
          subtitle: "From an incoming file to a sales report",
          byline: "Prashansa Tuladhar",
          date: "Developer workshop",
          visual: "layers",
          notes: "Introduce the example and explain which parts are illustrative.",
        },
        {
          type: "statement",
          title: "Keep the original file",
          headline: "A replay begins with the input.",
          body: "Record the file key and arrival time before processing.",
          notes: "Explain how to find the original input for a failed run.",
        },
      ],
    },
    {
      title: "Reference",
      appendix: true,
      slides: [
        {
          type: "table",
          title: "Two useful identifiers",
          columns: ["Name", "Meaning"],
          rows: [
            ["File key", "Identifies a stored input"],
            ["Run ID", "Identifies one processing attempt"],
          ],
          notes: "Multiple runs may refer to a single stored file.",
        },
      ],
    },
  ],
};
```

| Field | Required | Meaning |
|---|---|---|
| `title` | Yes | Document title in PowerPoint properties |
| `footer` | Yes | Footer text on content, closing and appendix layouts |
| `sections` | Yes | Nonempty array of PowerPoint sections |
| `sections[].title` | Yes | Unique, nonempty section name |
| `sections[].slides` | Yes | Nonempty ordered array of slide objects |
| `sections[].appendix` | No | Set `true` for an appendix section |

A PowerPoint section is an organizational boundary. Add an explicit slide with `type: "section"` wherever you want a visible dark divider.

## Rules shared by all slides

Every slide requires `type`, `title` and `notes`. Every example below is a complete slide object suitable for a `slides` array.

| Field | Meaning |
|---|---|
| `type` | One of the 18 names below, case sensitive |
| `title` | Visible slide heading, including on `statement`, `quote` and `closing` |
| `notes` | Speaker notes, added once to the PowerPoint notes page |
| `appendix` | Optional boolean overriding the section's appendix flag |
| `extras` | Optional array of up to six small annotations |

Dark title, divider and closing layouts take priority over the appendix flag.

Use a string for ordinary text. Use an array of runs to emphasize selected words.

```js
body: [
  { text: "Keep the " },
  { text: "original file", bold: true, color: "bronze" },
  { text: " for replay." },
]
```

Each run needs a string `text`. `bold` and `color` are optional. Include spaces where runs meet. Use `\n` for a manual line break. Do not insert literal bullet symbols.

A list of points is an array of text values. A point with multiple runs is a nested array.

```js
items: [
  "Save the original file.",
  [
    { text: "Record the " },
    { text: "file key", bold: true },
    { text: "." },
  ],
]
```

All displayed text fields accept strings or runs. PowerPoint metadata, section names, notes, chart category and series names, chart units and flow IDs use the combined plain text. Those fields cannot retain individual run formatting. Structural fields such as `type`, `kind`, `tone`, `icon`, `visual` and `valueFormat` are ordinary strings.

### Color and tone

Use named colors for text runs.

| Name | Color | Intended use |
|---|---|---|
| `ink` | `1F2A33` | Standard text |
| `white` | `FFFFFF` | Text on dark backgrounds |
| `muted` | `5E6B78` | Captions and secondary text |
| `card` | `EEF2F5` | Neutral cards |
| `highlight` | `FBEBD3` | Highlighted cards |
| `amber` | `E39B2F` | Highlights and dark-slide emphasis |
| `grey` | `8C99A6` | Arrows and comparison bars |
| `blue` | `2F7FA8` | Supporting blue |
| `green` | `4C9A6A` | Accepted status |
| `red` | `C2503A` | Rejected status |
| `bronze` | `A8672E` | Original data |
| `silver` | `657381` | Validated data |
| `gold` | `BA870A` | Business aggregates |
| `goldText` | `8E5C00` | Small gold text on light backgrounds |
| `insights` | `5B4B8A` | Published insights |
| `dark` | `1F2A33` | Dark cards |
| `night` | `2B3843` | Secondary dark cards |
| `pale` | `C9D2DA` | Secondary text on dark slides |

A six-digit RGB hex string without `#` is also accepted for a run. Prefer the named palette. Check custom colors against the actual background.

The silver fill is darkened from the original `8A97A5` to keep white labels readable. Gold uses the warmer `BA870A`.

| Layer | Approximate white-text contrast |
|---|---|
| Bronze | 4.5:1 |
| Silver | 4.8:1 |
| Gold | 3.2:1 |
| Insights | 6.8:1 |

Gold meets the 3:1 threshold for bold text of at least 14 pt. The library uses white bold headings and dark body text on gold cards. Dark text on this gold has approximately 4.6:1 contrast. Small gold text in light table cells automatically uses `goldText`.

The regular `tone` choices are `default`, `highlight`, `dark`, `bronze`, `silver`, `gold` and `insights`. Omitted tones normally use `default`. The comparison's right column defaults to `highlight`. Matrix items default to `dark`.

Reserve `ok`, `review` and `retake` for status chips. Use a layer's full-color fill only when the item explicitly represents that layer. Ordinary cards use a light grey fill. Prefer one highlighted card in a grid.

### Automatic text sizing

For variable-size text, the library chooses the largest font size that fits the available text box in half-point increments. The estimate accounts for word wrapping, explicit line breaks, available height, font weight and approximate character widths.

A fit warning appears only when the minimum size still fails the estimate. The library retains the minimum size so the writer can identify the text that needs editing.

Card and step heights respond to their content. All cards in a grid share the same height and aligned heading and body positions. Flow node labels remain at 16 pt bold. Tables use fixed typography within each page.

| Element | Minimum pt | Preferred maximum pt |
|---|---:|---:|
| Cover title | 42 | 42 |
| Cover subtitle | 20 | 20 |
| Cover byline | 16 | 16 |
| Content title | 36 | 36 |
| Section title | 40 | 40 |
| Agenda label | 18 | 21 |
| Statement headline | 28 | 32 |
| Statement body | 18 | 20 |
| Card heading | 18 | 20 |
| Card body | 14 | 18 |
| Step heading | 18 | 20 |
| Step body | 14 | 18 |
| Comparison heading | 20 | 23 |
| Comparison points | 14 | 18 |
| Chip label | 18 | 20 |
| Chip explanation | 14 | 19 |
| Flow node label | 16 | 16 |
| Flow node detail | 12 | 13 |
| Flow group label | 11 | 11 |
| Flow edge label | 11 | 12 |
| Chart title | 15 | 15 |
| Chart category and value axes | 13 | 13 |
| Chart data labels | 15 | 15 |
| Chart legend | 13 | 13 |
| Stat label | 16 | 20 |
| Stat detail | 12 | 16 |
| Regular table heading | 16 | 16 |
| Regular table cell | 14 | 14 |
| Dense table heading and cell | 13 | 13 |
| Matrix item | 13 | 14 |
| Caption | 11 | 12 |
| Code | 12 | 13 |
| Source credit | 10 | 10 |
| Footer | 11 | 11 |

Font sizes are controlled by the library. Do not add font-size options to the seed.

The model cannot reproduce every PowerPoint line break. Inspect the exported images after changing content.

### Writing limits

The following word limits are editorial maximums for a live presentation. The builder enforces array sizes, grid bounds, required fields and other structural constraints. A short string containing a long identifier can still overflow.

| Shared field | Recommended maximum |
|---|---|
| Document title | 14 words |
| Section name | 6 words |
| Footer | 16 words or 120 characters |
| Content title | 10 words or about 42 characters |
| Appendix title | 8 words or about 36 characters |
| Caption | 20 words or 125 characters |
| Source | 18 words or 140 characters |
| Notes | 120 words per slide, usually 45 to 100 |
| Annotation | 6 words |
| Badge | 3 characters |
| Visible text | 90 words per slide, subject to the tighter limits below |

Visible word counts include titles, labels, captions and annotations. They exclude the footer, speaker notes and individual plotted numbers. Keep headings on one line wherever possible. End titles without a period.

Plan about 22 to 26 main slides for a 30-minute talk, including short dividers and time for questions. Put detailed reference material after the closing slide.

When an overflow warning appears, shorten the wording, reduce the number of items or split the slide. Keep the library's minimum sizes.

## 1. `title`

Required fields are `title`, `subtitle`, `byline`, `date` and `notes`. Set `visual: "layers"` for the four colored plates. Without `visual`, the frame displays a simple numbered opening marker.

Use up to 10 title words, 16 subtitle words, 8 byline words and 5 date words. Keep the slide under 38 words.

```js
{
  type: "title",
  title: "From files to decisions",
  subtitle: "A guide to the four layers of Pustak",
  byline: "Prashansa Tuladhar",
  date: "Developer workshop",
  visual: "layers",
  notes: "Introduce the audience to the example order file.",
}
```

## 2. `section`

Required fields are `kicker`, `title`, `subtitle` and `notes`. This is a visible dark divider and does not create a PowerPoint section by itself.

Use up to 3 kicker words, 8 title words and 16 subtitle words. Keep the slide under 27 words.

```js
{
  type: "section",
  kicker: "Part 2",
  title: "Find the delay",
  subtitle: "Separate work in the queue from work in progress.",
  notes: "Move from the architecture example to the timing example.",
}
```

## 3. `agenda`

`items` is an array of 2 to 6 objects. Each requires `label` and `minutes`. A positive number receives a `min` suffix. A text value is displayed as written.

Each item accepts an optional `badge` containing 1 to 3 characters without spaces. Examples include `"A"`, `"S0"` and `"T1"`. The badge appears inside a 42 pt amber circle. Without a custom badge, numbering starts at 1.

The library recognizes existing `S0` or `T1` style prefixes at the start of labels and moves them into the badge. A matching explicit badge prefix is also removed from the displayed label.

Use up to 8 words per label and 3 words per time value. Keep the slide under 60 words.

```js
{
  type: "agenda",
  title: "Our 30-minute plan",
  items: [
    { badge: "A", label: "Follow an order", minutes: 10 },
    { badge: "B", label: "Measure the delay", minutes: 10 },
    { badge: "C", label: "Choose a change", minutes: 7 },
    { badge: "Q", label: "Questions", minutes: 3 },
  ],
  notes: "Reserve the last three minutes for questions.",
}
```

## 4. `statement`

`headline` and `body` are required. Optional `side` requires `big` and `label`.

Use up to 14 headline words and 30 body words. With a side card, aim for 10 headline words and 22 body words. Use 7 characters for `big` and 8 words for `label`. Keep the slide under 60 words.

```js
{
  type: "statement",
  title: "A replay starts with the source",
  headline: "Keep every original file.",
  body: "A stored file lets us repeat a failed transformation.",
  side: { big: "4", label: "layers to trace" },
  notes: "Explain why preserving the input makes debugging easier.",
}
```

## 5. `cards`

`cards` contains 2 to 10 objects. Each requires `heading` and `body`. Optional `icon` is an exact export name from `react-icons/fa6`. Without an icon, the card gets a numbered amber dot. `tone` is optional.

`columns` accepts 2 to 5. It defaults to the smaller of 3 and the card count. `rows` accepts 1 or 2 and defaults to the minimum needed for the selected columns. Use every row. Specify both dimensions explicitly for grids larger than six cards.

Optional `caption` appears below the grid.

The library measures the longest heading and body across the grid. All rows receive equal card heights. A standard three-column, two-row grid uses 277.2 by 151.2 pt cards with 21.6 pt horizontal gaps. The vertical gap is 36 pt without a caption and approximately 25 pt with one.

One-row cards place their icon or number above the heading. Two-row cards place it beside the heading to preserve body space.

| Grid | Heading maximum | Body maximum per card |
|---|---|---|
| 2 or 3 columns, one row | 5 words | 25 words |
| 4 columns, one row | 3 words | 16 words |
| 5 columns, one row | 2 short words | 12 words |
| 2 or 3 columns, two rows | 3 words | 12 words |
| 4 or 5 columns, two rows | 1 short word | 4 short words |

Keep the whole slide under 90 words. Narrow two-row grids have very little room for text. Prefer three columns for a six-card slide.

Use `default` or omit `tone` for neutral cards. Use `highlight` for a focal card. The dark option remains available for deliberate emphasis. Only explicit layer tones produce full medallion-color fills.

```js
{
  type: "cards",
  title: "Two kinds of storage",
  columns: 2,
  rows: 1,
  cards: [
    { heading: "Bronze", body: "Preserve the source file.", icon: "FaDatabase", tone: "bronze" },
    { heading: "Silver", body: "Store validated events.", icon: "FaFilter", tone: "silver" },
  ],
  caption: "Both layers retain the source identifier.",
  notes: "Describe how a validated row refers back to the original file.",
}
```

## 6. `steps`

`steps` contains 3 to 6 objects with `heading`, `body`, optional `tone` and optional `badge`. `highlight` is an optional zero-based step index. A highlighted layer retains its layer fill and gains an amber outline. Other selected steps use the highlighted fill.

`caption` is optional.

The `badge` field accepts a short string, number or text runs containing 1 to 3 characters without spaces. Badges use 42 pt amber circles. Without a custom badge, the steps are numbered from 1.

Existing headings starting with `S0`, `S1`, `T0`, `T1` and similar identifiers automatically use those identifiers as badges. A matching prefix is removed from the heading. Prefer supplying the badge and heading separately in new seeds.

The cards share a content-based height. The grey arrows remain vertically centered on the cards.

Use up to 3 heading words and 12 body words for 3 or 4 steps. At 5 or 6 steps, use 1 short heading word and up to 8 body words. Keep the slide under 80 words.

```js
{
  type: "steps",
  title: "Build up to a full run",
  steps: [
    { badge: "S0", heading: "Prepare", body: "Choose a test file." },
    { badge: "S1", heading: "Validate", body: "Check keys and amounts." },
    { badge: "S2", heading: "Replay", body: "Repeat the same delivery." },
    { badge: "S3", heading: "Compare", body: "Verify counts and totals." },
  ],
  highlight: 3,
  caption: "Advance only when the previous check passes.",
  notes: "Explain the expected outcome at each stage.",
}
```

## 7. `flow`

The diagram uses a zero-based grid. Columns increase to the right. Rows increase downward.

| Field | Constraints |
|---|---|
| `cols` | 1 to 8, default 6 |
| `rows` | 1 to 5, default 4 |
| `nodes` | 2 to 16 node objects |
| `edges` | 1 to 24 connections |
| `groups` | Optional array of up to 6 separate, nonoverlapping groups |
| `caption` | Optional |

Each node requires a unique text `id`, a `label`, `col` and `row`. Optional `w` and `h` are positive integer cell spans, each defaulting to 1. A node must fit within the grid. Two nodes cannot reserve the same grid cell. Optional `sub` is a short secondary label. Optional `tone` sets its fill.

Each edge requires `from` and `to` referring to different node IDs. Optional `label` adds an 11 to 12 pt white-backed label. `dashed: true` requests a dashed connection.

Each group requires `label`, `cols: [first, last]` and `rows: [first, last]`. Both ranges include their endpoints. Optional `tone` sets the group tint. Group labels occupy the upper part of the first row.

The grid uses the complete diagram area from x 43.2 to 914.4 pt and y 108 to 470 pt. Empty rows and columns become narrower routing channels. Occupied tracks receive the remaining space.

### Node sizing and placement

The grid determines the space available to each node. The visible node is centered within that space.

- Main labels are 16 pt Arial bold.
- Secondary labels use 12 to 13 pt Calibri.
- Horizontal padding is 12 pt on each side.
- The preferred minimum node height is 100 pt when the allocated grid space permits it.
- The layout targets 80 percent of the available track height while retaining the content-based height cap.
- The cap is approximately 1.6 times the estimated text block height, with room for padding and the preferred minimum.
- Increasing `h` reserves additional rows for longer content.
- Nodes in a single horizontal row share a vertical center.
- Nodes in a single vertical column share a content-based width and horizontal center.

The optional caption sits below the diagram, beginning at y 474 pt.

### Connections

Connectors use 1.5 pt grey lines and large triangular arrowheads. Each edge receives its own attachment point. Ports remain at least 14 pt apart on a side and at least 10 pt from corners.

The router prefers straight connections where the source and target overlap along one axis. A wide node can receive several vertical connections directly below their source nodes. Branches and merges receive separate ports.

The router reserves clearance around node boxes, group titles and edge labels. It places labels away from bends and crossings. If the initial routing order fails, it retries the complete diagram with the shortest connections first.

Leave an empty row or column for labeled connections and branches. A crowded graph can still fail routing. Move nodes, remove a label or split the diagram when the builder reports an impossible connection.

For a one-cell node, use 1 or 2 label words and up to 3 words in `sub`. Use at most 3 words in a group or edge label. Prefer 5 to 9 nodes and no more than 12 connections on a live slide. The hard maximum is 16 nodes. Keep the slide under 70 visible words.

Prefer two or three occupied rows for diagrams with sublabels. With four or five occupied rows, the grid can provide less than 100 pt per node. Omit sublabels or increase `h` where needed.

```js
{
  type: "flow",
  title: "A file starts background work",
  cols: 3,
  rows: 3,
  groups: [
    { label: "Storage", cols: [0, 2], rows: [0, 0], tone: "silver" },
  ],
  nodes: [
    { id: "b", label: "Bronze", col: 0, row: 0, tone: "bronze" },
    { id: "s", label: "Silver", col: 2, row: 0, tone: "silver" },
    { id: "q", label: "Queue", col: 0, row: 2 },
    { id: "w", label: "Worker", col: 2, row: 2, tone: "dark" },
  ],
  edges: [
    { from: "b", to: "s" },
    { from: "b", to: "q", label: "File key", dashed: true },
    { from: "q", to: "s" },
    { from: "q", to: "w" },
    { from: "w", to: "s", dashed: true },
  ],
  caption: "A request identifies the file to process.",
  notes: "The queue carries the file key. The worker reads the original data.",
}
```

A one-row pipeline can use the following arrangement.

```js
{
  type: "flow",
  title: "How data reaches the app",
  cols: 5,
  rows: 1,
  nodes: [
    { id: "source", label: "Source", col: 0, row: 0 },
    { id: "dti", label: "DTI", col: 1, row: 0, tone: "bronze" },
    { id: "clean", label: "Clean tables", col: 2, row: 0, tone: "silver" },
    { id: "metrics", label: "Metrics", col: 3, row: 0, tone: "gold" },
    { id: "app", label: "App", col: 4, row: 0, tone: "insights" },
  ],
  edges: [
    { from: "source", to: "dti" },
    { from: "dti", to: "clean" },
    { from: "clean", to: "metrics" },
    { from: "metrics", to: "app" },
  ],
  notes: "Follow the source data through each stage to the application.",
}
```

## 8. `chart`

`chart` is required. It produces an editable PowerPoint chart with an embedded workbook.

| Chart field | Meaning |
|---|---|
| `kind` | `bar`, `barH`, `stacked`, `line` or `doughnut` |
| `categories` | 1 to 12 text labels |
| `series` | 1 to 6 objects containing `name` and `values` |
| `unit` | Optional chart heading describing the measurement |
| `highlight` | Optional zero-based category index |
| `layerTones` | Optional boolean, default `false` |
| `axisMax` | Optional positive upper value-axis limit |
| `majorUnit` | Optional positive interval between major value-axis ticks |
| `valueFormat` | Optional Excel format string, default `#,##0.##` |

`bar` uses vertical columns. `barH` uses horizontal bars. `stacked` uses stacked columns. `line` uses connected markers. `doughnut` uses one series with nonnegative values and a positive total.

Each series requires exactly one finite number per category. Use actual numbers without formatted units. With `valueFormat: "0%"`, supply `0.25` for 25 percent. Useful formats include `0`, `0.0`, `#,##0` and `0.0%`.

### Axes and labels

Every bar, horizontal bar and stacked column chart starts its value axis at zero. The library writes the zero baseline into the native chart XML. These chart kinds require nonnegative data.

The automatic upper bound allows approximately 10 percent headroom above the largest value. Stacked charts use the largest combined category total. `axisMax` can set an explicit upper bound and must accommodate every plotted value. `majorUnit` controls the spacing between major ticks.

Category and value axes use 13 pt text. Data labels use 15 pt bold text. Chart titles use 15 pt bold text. Axis labels and external data labels use muted `5E6B78`. Internal labels use a contrasting foreground.

Value gridlines use `D9DEE3` at 0.75 pt. Category gridlines and chart frames are hidden. The source line remains 10 pt.

### Color

The default chart palette uses one amber focal category or series, with grey comparisons. A single-series bar chart highlights the first category unless `highlight` specifies another.

Multi-series charts use amber for the first series and grey shades for comparisons. An explicit category highlight uses native PowerPoint point formatting.

Doughnuts use amber and deck grey shades. To display medallion layer colors, set `layerTones: true`. Matching category or series names select their respective layer colors. Other names follow the layer order.

An explicit category highlight takes priority over the layer color of that category.

### Supporting text

Optional `side` requires `big`, `label` and `body`. Optional `caption` explains the comparison. Optional `source` identifies the evidence.

Use up to 3 words per category or series, 7 words for `unit`, 7 characters for `side.big`, 7 words for `side.label` and 18 words for `side.body`. Prefer at most 6 categories with a side card, 8 without one and 5 doughnut segments. Keep the slide under 75 visible words.

```js
{
  type: "chart",
  title: "The update ran almost as long",
  chart: {
    kind: "barH",
    categories: ["Full load", "Update"],
    series: [{ name: "Duration", values: [118, 108] }],
    unit: "Elapsed minutes",
    highlight: 1,
    axisMax: 130,
    majorUnit: 20,
    valueFormat: "0",
  },
  side: {
    big: "91.5%",
    label: "of the full-load duration",
    body: "The update took 108 minutes against 118 minutes.",
  },
  caption: "Compare the two elapsed durations from the same benchmark.",
  source: "Source: example benchmark.",
  notes: "Explain the benchmark conditions and its limitations.",
}
```

For stacked columns, keep segment labels readable and verify the visible totals. For a doughnut, avoid tiny segments. State whether percentages, counts or durations are plotted.

## 9. `stats`

`stats` contains 3 to 5 objects. Each requires `big` and `label`. Optional `sub` gives context. Optional `tone` sets the fill. Use `caption` to identify the basis of the figures.

Stat cards share a height based on their labels and supporting text. The main figure stays on one line.

Use up to 7 characters for `big`, 5 words for `label` and 9 words for `sub`. For five cards, aim for 5 characters, 4 words and 6 words respectively. Keep the slide under 80 words.

```js
{
  type: "stats",
  title: "One batch has three possible outcomes",
  stats: [
    { big: "840", label: "accepted rows" },
    { big: "110", label: "review cases", tone: "highlight" },
    { big: "50", label: "rejected rows", tone: "dark" },
  ],
  caption: "Illustrative counts from a 1,000-row batch.",
  notes: "The three outcomes are mutually exclusive and sum to one thousand.",
}
```

## 10. `compare`

`left` and `right` each require `heading` and an `items` array of 1 to 5 text values. Each column accepts `tone`. `verdict` is required.

The builder chooses a common bullet size for all points within each column. This preserves consistent paragraph spacing.

Use up to 5 heading words, 9 words per bullet and 16 words for the verdict. Prefer 3 or 4 points per side. Keep the slide under 90 words.

```js
{
  type: "compare",
  title: "How a repeat delivery changes the result",
  left: {
    heading: "Append every copy",
    items: ["Write the event twice.", "Count its payment twice."],
  },
  right: {
    heading: "Check event identity",
    items: ["Recognize the existing version.", "Keep the payment total stable."],
    tone: "highlight",
  },
  verdict: "Replay a test file and check the resulting total.",
  notes: "An event key must distinguish a duplicate from a correction.",
}
```

## 11. `table`

`columns` contains 2 to 7 headers. Each header can be a text value or an object with `label` and optional `shortPath`.

`rows` contains one or more arrays of data cells. Every row needs the same number of cells as the header.

Use strings or runs for cell values. Write numeric cells as formatted strings. An empty string is permitted in a data cell.

| Field | Required | Meaning |
|---|---|---|
| `columns` | Yes | Array of 2 to 7 header labels or column objects |
| `rows` | Yes | Array of data rows, automatically split when necessary |
| `widths` | No | Positive relative column widths |
| `highlightRow` | No | Zero-based data row index to emphasize |
| `firstColBold` | No | Boolean controlling bold key-column text |
| `caption` | No | Caption below the table |

`widths` must contain one positive number per column. `[1, 2, 1]` gives the middle column half the table width. Without weights, columns are equal except for the three-column evidence layout described below.

`highlightRow` excludes the header. The selected data row receives the highlighted fill and bold text.

### Short file locations

Use a column object with `shortPath: true` to remove directory prefixes from displayed repository locations.

```js
columns: [
  "ID",
  "Finding",
  { label: "Location", shortPath: true },
]
```

For example, `src/pipelines/orders/ingest_source.py:219` appears as `ingest_source.py:219`. Windows paths with backslashes are supported. Preserve the line reference in the supplied value.

The library adds the original locations to the speaker notes of the corresponding page. A location already present in the supplied notes is not repeated.

Three-column tables with `shortPath: true` on the last column default to widths of 12%, 50% and 38%. Explicit `widths` override this default.

Use `shortPath` only on columns containing file locations. It is intended for paths and line references.

### Key columns

Use `firstColBold` when the first column contains terms, keys, identifiers, component names or other row labels.

| Number of columns | Default `firstColBold` |
|---|---|
| 2 or 3 | `true` |
| 4 to 7 | `false` |

Set `firstColBold: true` to enable bold keys in a wider table. Set `firstColBold: false` to disable automatic key emphasis in a two-column or three-column table.

The header and highlighted rows remain bold. Explicit bold runs are also preserved.

### Row heights and typography

The header is additional to the data row count.

| Available space | Header | Data cells |
|---|---|---|
| At least 32 pt per row | 16 pt bold | 14 pt |
| Less than 32 pt per row | 13 pt bold | 13 pt |

Without a caption, the full 362 pt content area fits 10 data rows and a header at 32 pt or more per row. A caption reserves 34 pt and leaves room for 9 data rows and a header at the regular size.

Rows with wrapped text receive more height when available. The library measures required heights before constructing slides. It uses fixed typography within a table page and splits a table when its contents exceed the available height.

Each page contains at most 12 data rows. Continuation slides repeat the title, column headings, caption and notes and stay in the original PowerPoint section. The original row highlight follows its row to the correct page. Optional slide annotations appear on the first page only.

The build prints a notice when a seed table produces multiple slides. The reported deck slide count includes these continuation pages.

Use up to 3 words per header and 6 words per cell in a small table. At 6 or 7 columns, aim for 1 to 3 words per cell. Keep evidence findings to eight words where possible. With 8 to 12 data rows, keep each cell on one line wherever possible.

Keep the slide under 90 visible words or move detailed data into an appendix.

```js
{
  type: "table",
  title: "Where an update can lose rows",
  columns: [
    "ID",
    "Finding",
    { label: "Location", shortPath: true },
  ],
  widths: [12, 50, 38],
  rows: [
    ["R1", "A missing key prevents matching.", "src/orders/ingest_source.py:219"],
    ["R2", "An empty batch hides a failure.", "src/orders/validate_batch.py:84"],
  ],
  firstColBold: true,
  caption: "Illustrative findings for a code review.",
  notes: "Explain how each condition could affect the example pipeline.",
}
```

## 12. `timeline`

`phases` contains 3 to 5 objects. Each requires `label`, `when` and an `items` array of 1 to 4 text values. `tone` is optional. The phases appear in array order.

Use up to 3 words for a phase label, 4 for the timing and 6 per milestone. For 4 or 5 phases, use 2 or 3 milestones per phase with up to 4 words each. Keep the slide under 85 words.

```js
{
  type: "timeline",
  title: "A three-week experiment",
  phases: [
    { label: "Measure", when: "Week 1", items: ["Collect run timings."], tone: "highlight" },
    { label: "Test", when: "Week 2", items: ["Replay one file."] },
    { label: "Decide", when: "Week 3", items: ["Review the evidence."], tone: "dark" },
  ],
  notes: "The phases are proposals. Confirm owners and dates with the team.",
}
```

## 13. `chips`

`chips` contains 2 to 5 objects. Each requires `label`, `text` and `tone`. Supported chip tones are `ok`, `review`, `retake`, `bronze`, `silver`, `gold` and `insights`.

`callout` requires `heading` and `body`.

Use up to 2 short words per label, 12 words per explanation, 4 words for the callout heading and 18 words for its body. Keep the slide under 85 words.

```js
{
  type: "chips",
  title: "Give every record an outcome",
  chips: [
    { label: "Accept", tone: "ok", text: "The required fields are valid." },
    { label: "Review", tone: "review", text: "The versions disagree." },
    { label: "Reject", tone: "retake", text: "The event key is missing." },
  ],
  callout: {
    heading: "Keep the reason",
    body: "Record the decision with the original row.",
  },
  notes: "Explain the difference between an ambiguous record and an invalid one.",
}
```

## 14. `code`

`code` is one string containing newline characters or an array of runs. It is limited to 12 lines. `lang` identifies the example. `explain` is an array of 1 to 5 points.

The code uses 12 to 13 pt Courier New. Keep each line within 64 characters. Use spaces for indentation. Text runs can emphasize keywords on the dark panel.

Use up to 3 words for `lang`, 12 words per explanation point and 60 visible prose words for the slide. Keep the code focused on one operation.

```js
{
  type: "code",
  title: "Count validated events",
  lang: "SQL",
  code: "SELECT COUNT(*) AS events\nFROM silver_orders;",
  explain: [
    "Read the validated order table.",
    "Compare the count before and after a replay.",
  ],
  notes: "Check the event definition before treating this as a business count.",
}
```

## 15. `quote`

`quote` and `by` are required. The library supplies the opening quotation mark. Use a real attribution or identify an original workshop question as a discussion prompt.

Use up to 28 quotation words and 10 attribution words. Keep the slide under 48 words.

```js
{
  type: "quote",
  title: "A question for the design review",
  quote: "What would happen if the same file arrived twice?",
  by: "Workshop discussion prompt",
  notes: "Invite the group to identify which results should stay unchanged.",
}
```

## 16. `matrix`

`xLabel` and `yLabel` are required. `items` contains 1 to 12 objects, each with `label`, `x`, `y` and optional `tone`.

Both coordinates are numbers from 0 through 1. Larger `x` moves right. Larger `y` moves up. A value of `0.5` belongs to the right or upper half.

The quadrant names assume increasing effort on the horizontal axis and increasing impact on the vertical axis.

| Position | Name |
|---|---|
| Upper left | Quick wins |
| Upper right | Major projects |
| Lower left | Fill-ins |
| Lower right | Defer |

Labels use 13 to 14 pt bold text. Their boxes grow with the label length and move within their quadrants to avoid collisions. A leader indicates a displaced position. Keep points away from quadrant headings and boundaries for the clearest result.

Use up to 3 words per axis label and 3 short words per item. Prefer 4 to 8 items. Avoid placing more than 3 closely spaced points in one quadrant. Keep the slide under 55 words.

```js
{
  type: "matrix",
  title: "Which improvement comes first?",
  xLabel: "Effort",
  yLabel: "Impact",
  items: [
    { label: "Queue metrics", x: 0.2, y: 0.8, tone: "dark" },
    { label: "Worker scaling", x: 0.75, y: 0.75, tone: "insights" },
    { label: "Rename logs", x: 0.2, y: 0.2, tone: "silver" },
    { label: "New scheduler", x: 0.8, y: 0.2, tone: "gold" },
  ],
  notes: "These positions are discussion estimates. Invite the team to challenge them.",
}
```

## 17. `closing`

`headline`, `points` and `links` are required. `points` contains 1 to 4 actions. `links` contains 1 to 3 resource labels or full URLs.

A complete `https://`, `http://` or `mailto:` value becomes a hyperlink. Plain resource labels are displayed without a target. Use links that fit comfortably in their cards.

Use up to 13 words for the headline and 12 per action. With two link cards, keep each link below 48 characters. With three cards, keep each below 30 characters. Keep the slide under 70 words.

```js
{
  type: "closing",
  title: "Choose the first test",
  headline: "Agree on one file and one expected result.",
  points: [
    "Choose a representative test batch.",
    "Record the current total.",
    "Replay the batch and compare.",
  ],
  links: ["Workshop exercise", "Appendix | Replay checks"],
  notes: "Ask for an owner and a date for the first controlled replay.",
}
```

## 18. `image`

Supply `title`, `image`, `alt` and `notes`. Set `image` to the path of a PNG or JPEG file relative to `decks/`. Describe the picture in `alt`. Use a string of at most 160 characters. PowerPoint stores this text on the picture.

Use `caption` for one line below the picture. Use at most 140 characters. Use `side` for a list of up to 4 bullets to the right of the picture. Each bullet can contain up to 90 characters.

Omit `side` to give the picture the full content width. The library centers the complete picture in the available space. It keeps the original aspect ratio and adds a thin grey border. Use `appendix`, `source` and `extras` as on other content slides.

```js
{
  type: "image",
  title: "Find a failed run",
  image: "assets/app/run-history.png",
  alt: "The run history lists each run ID, start time and status. One row shows Failed.",
  caption: "Use the run ID to find the log for this attempt.",
  side: [
    "Find the row with the Failed status.",
    "Copy its run ID.",
  ],
  notes: "Show how to distinguish two attempts to process the same file.",
}
```

## Optional annotations

Any slide can contain `extras`. Coordinates use points measured from the upper left of a 960 by 540 pt slide. `x` increases rightward and `y` increases downward.

Each annotation requires `kind`, `text`, `x`, `y` and `w`. The height is fixed at 24 pt. A `tag` gets a highlighted rounded background. A `note` is muted text.

```js
extras: [
  { kind: "tag", text: "Illustrative data", x: 730, y: 415, w: 175 },
  { kind: "note", text: "One test batch", x: 50, y: 440, w: 190 },
]
```

Use no more than six annotations. Prefer one or two. Annotations do not reserve space in the main layout. Place them over empty space and inspect their renders.

## Layout reference

All measurements below are points.

| Region | Position |
|---|---|
| Slide | 960 by 540 |
| Main left edge | 43.2 |
| Main right edge | 914.4 |
| Content width | 871.2 |
| Content title | x 43.2, y 25.2, height 64.8 |
| Content area | y 108 through 470 |
| Flow diagram | x 43.2 through 914.4, y 108 through 470 |
| Flow caption | y 474, height 23 |
| Footer and slide number | y 504 |
| Standard card corner radius | 8.6 |
| Three-column, two-row card | 277.2 by 151.2 |
| Step and agenda badge diameter | 42 |

The theme uses Arial headings and Calibri body text. The library retains the shared title and footer positions across content layouts.

## Evidence and notes

Use one message per slide. Identify the measurement period, population, unit and source for every quantitative claim. Put the basis in a caption and the exact values, assumptions and caveats in the notes.

Mark fictional data explicitly. For a roadmap, distinguish a proposed date from an agreed commitment. Keep customer information and private credentials out of slide content and notes.

## Quality checks

This revision has been reviewed at source level. The updated chart XML, arrowheads, table pagination and typography still require a fresh build and PowerPoint render.

1. Build `sample` and the production seeds. Read every warning and table pagination notice.
2. If the PowerPoint skill scripts are available, set `PPTX_SKILL_DIR` to their parent directory. The builder then runs `scripts/office/validate.py` and `scripts/slide_text.py` after applying the theme. Set `PYTHON` to a Python executable path if needed.
3. Read the extracted text and notes. Check slide order, numbers, spelling, sources and missing content.
4. Open the file in PowerPoint. Investigate any repair prompt before distributing it.
5. Export with `tools/export.py`. Inspect every PNG at full resolution. Check the notes PDF for page fit.
6. Verify that every bar and column chart starts at zero. Check data-label contrast, axis spacing and chart headroom.
7. Check branching flows for separate ports, visible arrowheads, comfortable node padding and unobstructed labels.
8. Check that step and agenda badges display identifiers once and that all rows within card grids have equal heights.
9. Check evidence tables for short filenames, original locations in notes, readable typography and correctly repeated headings on continuation pages.
10. Correct the seed or library, rebuild, export again and inspect the affected slides.

The text estimator is approximate. PowerPoint is the final authority on line breaks, chart placement and note pagination.
