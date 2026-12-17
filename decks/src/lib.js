"use strict";

const PptxGenJS = require("pptxgenjs");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const icons = require("react-icons/fa6");
const sharp = require("sharp");
const fs = require("node:fs");
const path = require("node:path");
const { crc32, inflateRawSync } = require("node:zlib");
const { applyTheme } = require("../tools/apply_theme.js");

const THEME = {
  name: "Pustak",
  headFontFace: "Arial",
  bodyFontFace: "Calibri",
  colors: {
    dk1: "1F2A33",
    lt1: "FFFFFF",
    dk2: "5E6B78",
    lt2: "EEF2F5",
    accent1: "E39B2F",
    accent2: "8C99A6",
    accent3: "A8672E",
    accent4: "657381",
    accent5: "BA870A",
    accent6: "5B4B8A",
    hlink: "2F7FA8",
    folHlink: "5B4B8A",
  },
};

// All layout calculations use points. Convert only at the PowerPoint boundary.
const X = 43.2;
const Y = 108;
const W = 871.2;
const BOTTOM = 470;
const FOOTER_Y = 504;
const GAP = 21.6;
const RADIUS = 8.6;
const inch = n => n / 72;
const box = (x, y, w, h) => ({
  x: inch(x), y: inch(y), w: inch(w), h: inch(h),
});
const layers = ["bronze", "silver", "gold", "insights"];
const types = [
  "title", "section", "agenda", "statement", "cards", "steps", "flow",
  "chart", "stats", "compare", "table", "timeline", "chips", "code",
  "quote", "matrix", "closing", "image",
];

const SIZE = {
  cardHeading: [18, 20],
  cardBody: [14, 18],
  stepHeading: [18, 20],
  stepBody: [14, 18],
  comparisonHeading: [20, 23],
  comparisonBody: [14, 18],
  chipLabel: [18, 20],
  chipBody: [14, 19],
  nodeLabel: [17, 17],
  nodeSub: [14, 14],
  statLabel: [16, 20],
  statSub: [12, 16],
  tableHeader: [16, 16],
  tableCell: [14, 14],
  tableDenseCell: [13, 13],
  matrixLabel: [13, 14],
  statementHeadline: [28, 32],
  statementBody: [18, 20],
  agendaLabel: [18, 21],
  caption: [14, 14],
  body: [14, 18],
};

const FLOW = {
  preferredHeight: 150,
  heightFactor: 1.6,
  padding: 12,
  textGap: 7,
  connectorWidth: 1.5,
};

const TABLE = {
  horizontalPad: 9,
  regularPad: 3,
  densePad: 2,
  preferredRowHeight: 34,
  maxRows: 12,
};

const BAND = {
  captionHeight: 40,
  sourceHeight: 16,
  between: 3,
  contentGap: 10,
  footerGap: 10,
};

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function list(value, name, min = 1, max = Infinity) {
  check(Array.isArray(value) && value.length >= min && value.length <= max,
    `${name} must be an array with ${min} to ${max === Infinity ? "any" : max} entries`);
  return value;
}

function integer(value, name, min, max) {
  check(Number.isInteger(value) && value >= min && value <= max,
    `${name} must be an integer from ${min} to ${max}`);
  return value;
}

function plain(value, name = "text") {
  if (typeof value === "string") return value;
  check(Array.isArray(value) && value.length > 0,
    `${name} must be a string or a nonempty array of text runs`);
  return value.map((r, i) => {
    check(r && typeof r.text === "string", `${name}[${i}].text is required`);
    check(r.bold === undefined || typeof r.bold === "boolean",
      `${name}[${i}].bold must be true or false`);
    return r.text;
  }).join("");
}

function required(value, name) {
  check(value !== undefined && value !== null, `Missing required field ${name}`);
  check(plain(value, name).trim().length > 0, `${name} cannot be empty`);
  return value;
}

function fields(obj, names, prefix = "") {
  check(obj && typeof obj === "object" && !Array.isArray(obj),
    `${prefix || "slide"} must be an object`);
  for (const name of names.split(" ")) required(obj[name], prefix + name);
}

function validateBadge(value, name) {
  if (value === undefined) return;
  const label = typeof value === "number" ? String(value) : plain(value, name);
  check(label.trim().length >= 1 && [...label.trim()].length <= 3 &&
    !/\s/.test(label.trim()), `${name} must be a short badge of 1 to 3 characters`);
}

function columnSpec(column, index) {
  if (typeof column === "string" || Array.isArray(column)) {
    return {
      label: required(column, `columns[${index}]`),
      shortPath: false,
    };
  }
  fields(column, "label", `columns[${index}].`);
  check(column.shortPath === undefined || typeof column.shortPath === "boolean",
    `columns[${index}].shortPath must be true or false`);
  return { label: column.label, shortPath: column.shortPath === true };
}

function validateSlide(s) {
  check(s && types.includes(s.type), `Unknown slide type "${s?.type}"`);
  fields(s, "title notes");
  const collection = (name, min, max, keys) => {
    list(s[name], name, min, max).forEach((item, i) => {
      fields(item, keys, `${name}[${i}].`);
    });
  };
  const points = (array, name, max) => {
    list(array, name, 1, max).forEach((item, i) => required(item, `${name}[${i}]`));
  };

  switch (s.type) {
    case "title":
      fields(s, "subtitle byline date");
      check(s.visual === undefined || s.visual === "layers",
        'title.visual must be "layers" when supplied');
      break;
    case "section":
      fields(s, "kicker subtitle");
      break;
    case "agenda":
      collection("items", 2, 6, "label");
      s.items.forEach((item, i) => {
        validateBadge(item.badge, `items[${i}].badge`);
        if (typeof item.minutes === "number") {
          check(Number.isFinite(item.minutes) && item.minutes > 0,
            `items[${i}].minutes must be positive`);
        } else required(item.minutes, `items[${i}].minutes`);
      });
      break;
    case "statement":
      fields(s, "headline body");
      if (s.side) fields(s.side, "big label", "side.");
      break;
    case "cards": {
      collection("cards", 2, 10, "heading body");
      const cols = integer(s.columns ?? Math.min(3, s.cards.length), "columns", 2, 5);
      const rows = integer(s.rows ?? Math.ceil(s.cards.length / cols), "rows", 1, 2);
      check(s.cards.length <= cols * rows && s.cards.length > cols * (rows - 1),
        "cards must fit the grid and use every row");
      break;
    }
    case "steps":
      collection("steps", 3, 6, "heading body");
      s.steps.forEach((item, i) => validateBadge(item.badge, `steps[${i}].badge`));
      if (s.highlight !== undefined) {
        integer(s.highlight, "highlight", 0, s.steps.length - 1);
      }
      break;
    case "flow":
      collection("nodes", 2, 16, "id label");
      list(s.edges, "edges", 1, 24);
      if (s.groups !== undefined) list(s.groups, "groups", 0, 6);
      break;
    case "chart": {
      const c = s.chart;
      check(c && ["bar", "barH", "stacked", "line", "doughnut"].includes(c.kind),
        "chart.kind must be bar, barH, stacked, line or doughnut");
      points(c.categories, "chart.categories", 12);
      list(c.series, "chart.series", 1, c.kind === "doughnut" ? 1 : 6)
        .forEach((series, i) => {
          fields(series, "name", `chart.series[${i}].`);
          check(Array.isArray(series.values) &&
            series.values.length === c.categories.length &&
            series.values.every(Number.isFinite),
          `chart.series[${i}].values needs one finite number per category`);
        });
      if (c.kind === "doughnut") {
        check(c.series[0].values.every(v => v >= 0) &&
          c.series[0].values.some(v => v > 0),
        "A doughnut needs nonnegative values and a positive total");
      }
      if (["bar", "barH", "stacked"].includes(c.kind)) {
        check(c.series.every(series => series.values.every(v => v >= 0)),
          "Bar and column charts require nonnegative values because their value axis starts at zero");
      }
      if (c.highlight !== undefined) {
        integer(c.highlight, "chart.highlight", 0, c.categories.length - 1);
      }
      if (c.layerTones !== undefined) {
        check(typeof c.layerTones === "boolean",
          "chart.layerTones must be true or false");
      }
      if (c.valueFormat !== undefined) {
        check(typeof c.valueFormat === "string" && c.valueFormat.trim(),
          "chart.valueFormat must be an Excel number format string");
      }
      if (c.axisMax !== undefined) {
        check(Number.isFinite(c.axisMax) && c.axisMax > 0,
          "chart.axisMax must be a positive number");
        const maximum = chartMaximum(c);
        check(c.axisMax >= maximum,
          `chart.axisMax must be at least ${maximum} to show every value`);
      }
      if (c.majorUnit !== undefined) {
        check(Number.isFinite(c.majorUnit) && c.majorUnit > 0,
          "chart.majorUnit must be a positive number");
      }
      if (s.side) fields(s.side, "big label body", "side.");
      break;
    }
    case "stats":
      collection("stats", 3, 5, "big label");
      break;
    case "compare":
      for (const key of ["left", "right"]) {
        fields(s[key], "heading", `${key}.`);
        points(s[key].items, `${key}.items`, 5);
      }
      fields(s, "verdict");
      break;
    case "table":
      list(s.columns, "columns", 2, 7).forEach(columnSpec);
      list(s.rows, "rows", 1).forEach((row, i) => {
        check(Array.isArray(row) && row.length === s.columns.length,
          `rows[${i}] must have ${s.columns.length} cells`);
        row.forEach((cell, j) => plain(cell, `rows[${i}][${j}]`));
      });
      if (s.widths !== undefined) {
        check(Array.isArray(s.widths) && s.widths.length === s.columns.length &&
          s.widths.every(v => Number.isFinite(v) && v > 0),
        "widths must contain one positive number per column");
      }
      if (s.highlightRow !== undefined) {
        integer(s.highlightRow, "highlightRow", 0, s.rows.length - 1);
      }
      if (s.firstColBold !== undefined) {
        check(typeof s.firstColBold === "boolean",
          "firstColBold must be true or false");
      }
      break;
    case "timeline":
      collection("phases", 3, 5, "label when");
      s.phases.forEach((p, i) => points(p.items, `phases[${i}].items`, 4));
      break;
    case "chips":
      collection("chips", 2, 5, "label text");
      s.chips.forEach((c, i) => check(
        ["ok", "review", "retake", ...layers].includes(c.tone),
        `chips[${i}].tone must be a status or layer tone`));
      fields(s.callout, "heading body", "callout.");
      break;
    case "code":
      fields(s, "code lang");
      check(plain(s.code).split(/\r?\n/).length <= 12,
        "code must have at most 12 lines");
      points(s.explain, "explain", 5);
      break;
    case "quote":
      fields(s, "quote by");
      break;
    case "matrix":
      fields(s, "xLabel yLabel");
      collection("items", 1, 12, "label");
      s.items.forEach((item, i) => {
        for (const a of ["x", "y"]) check(Number.isFinite(item[a]) &&
          item[a] >= 0 && item[a] <= 1, `items[${i}].${a} must be in 0..1`);
      });
      break;
    case "closing":
      fields(s, "headline");
      points(s.points, "points", 4);
      points(s.links, "links", 3);
      break;
    case "image": {
      fields(s, "image alt");
      check(typeof s.image === "string" && !path.win32.parse(s.image).root &&
        !path.posix.isAbsolute(s.image), "image must be a path relative to decks/");
      check(typeof s.alt === "string" && [...s.alt].length <= 160,
        "alt must be a string of at most 160 characters");
      if (s.caption !== undefined) {
        const caption = plain(s.caption, "caption");
        check(!/[\r\n\u000B\u2028\u2029]/.test(caption) && [...caption].length <= 140,
          "caption must be one line of at most 140 characters");
      }
      if (s.side !== undefined) {
        for (const [i, item] of list(s.side, "side", 0, 4).entries()) {
          required(item, `side[${i}]`);
          check([...plain(item)].length <= 90,
            `side[${i}] must have at most 90 characters`);
        }
      }
      break;
    }
  }

  if (s.caption !== undefined) required(s.caption, "caption");
  if (s.source !== undefined) required(s.source, "source");

  if (s.extras !== undefined) {
    list(s.extras, "extras", 0, 6).forEach((e, i) => {
      fields(e, "text", `extras[${i}].`);
      check(["tag", "note"].includes(e.kind), `extras[${i}].kind must be tag or note`);
      check([e.x, e.y, e.w].every(Number.isFinite) && e.x >= 0 && e.y >= 0 &&
        e.w > 0 && e.x + e.w <= 960 && e.y + 24 <= 540,
      `extras[${i}] needs x, y and w in points inside the slide`);
    });
  }
}

function palette(pres) {
  const C = pres.SchemeColor;
  return {
    ink: C.text1, white: C.background1, muted: C.text2, card: C.background2,
    amber: C.accent1, grey: C.accent2, bronze: C.accent3, silver: C.accent4,
    gold: C.accent5, insights: C.accent6,
    blue: THEME.colors.hlink, green: "4C9A6A", red: "C2503A",
    highlight: "FBEBD3", dark: C.text1, night: "2B3843", pale: "C9D2DA",
    goldText: "8E5C00",
  };
}

function luminance(hex) {
  const channels = [0, 2, 4].map(i => {
    const value = parseInt(hex.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(a, b) {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

// Silver 657381 provides approximately 4.8:1 contrast against white.
const silverUsesWhite = contrastRatio(THEME.colors.accent4, THEME.colors.lt1) >= 4.5;

function color(value, P) {
  if (Object.hasOwn(P, value)) return P[value];
  check(typeof value === "string" && /^[0-9A-Fa-f]{6}$/.test(value),
    `Unknown color "${value}". Use a palette name or six hex digits without #`);
  return value.toUpperCase();
}

function rich(value, P, size, lightTableCell = false) {
  if (typeof value === "string") return value;
  plain(value);
  return value.map(r => ({
    text: r.text,
    options: {
      ...(size !== undefined ? { fontSize: size } : {}),
      ...(r.bold !== undefined ? { bold: r.bold } : {}),
      ...(r.color !== undefined ? {
        color: lightTableCell && r.color === "gold" ? P.goldText : color(r.color, P),
      } : {}),
    },
  }));
}

function toneStyle(tone = "default", P) {
  const fills = {
    default: P.card, highlight: P.highlight, dark: P.ink,
    bronze: P.bronze, silver: P.silver, gold: P.gold, insights: P.insights,
    ok: P.green, review: P.amber, retake: P.red,
  };
  check(Object.hasOwn(fills, tone), `Unknown tone "${tone}"`);

  const dark = tone === "bronze" || tone === "insights" ||
    tone === "dark" || tone === "retake" ||
    (tone === "silver" && silverUsesWhite);

  const fg = dark ? P.white : P.ink;
  return {
    fill: fills[tone],
    fg,
    sub: tone === "default" ? P.muted : fg,
    body: fg,
    badgeFill: tone === "gold" ? P.ink : P.amber,
    badgeText: tone === "gold" ? P.white : P.ink,
    dark,
  };
}

function sizeRange(size) {
  return Array.isArray(size) ? size : [size, size];
}

// Approximate characters by their relative widths in the two theme fonts.
function characterUnits(value) {
  let units = 0;
  for (const ch of value) {
    if (/[ilI1.,:;'!|]/.test(ch)) units += 0.56;
    else if (/[MW@%&]/.test(ch)) units += 1.52;
    else if (/[A-Z0-9]/.test(ch)) units += 1.12;
    else if (/\s/.test(ch)) units += 0.55;
    else units += 1;
  }
  return units;
}

function estimate(value, w, size, opts = {}) {
  const { mono = false, bold = false, heading = false } = opts;
  const factor = mono ? 0.6 : heading ? 0.55 : bold ? 0.51 : 0.48;
  const capacity = Math.max(1, w / (size * factor));
  const lineHeight = size * (heading ? 1.18 : 1.22);
  let lines = 0;
  let longest = 0;
  let widest = 0;

  for (const paragraph of plain(value).split(/\r?\n/)) {
    lines++;
    if (mono || opts.wrap === false) {
      const length = mono ? paragraph.replace(/\t/g, "    ").length :
        characterUnits(paragraph);
      longest = Math.max(longest, length);
      widest = Math.max(widest, length);
      continue;
    }

    let used = 0;
    for (const word of paragraph.trim().split(/\s+/)) {
      if (!word) continue;
      const length = characterUnits(word);
      longest = Math.max(longest, length);
      const space = used ? 0.55 : 0;
      if (used && used + space + length > capacity) {
        widest = Math.max(widest, used);
        lines++;
        used = length;
      } else {
        used += space + length;
      }
    }
    widest = Math.max(widest, used);
  }

  return {
    capacity,
    lines,
    longest,
    widest,
    lineHeight,
    height: lines * lineHeight,
  };
}

function fits(model, h) {
  return model.longest <= model.capacity + 0.01 && model.height <= h + 0.75;
}

function fitText(warn, name, value, w, h, range, opts = {}) {
  const [floor, ceiling] = sizeRange(range);
  check(floor > 0 && ceiling >= floor, `Invalid font range for ${name}`);
  let model;
  for (let size = ceiling; size >= floor; size -= 0.5) {
    model = estimate(value, w, size, opts);
    if (fits(model, h)) return size;
  }
  model = estimate(value, w, floor, opts);
  const available = Math.max(0, Math.floor((h + 0.75) / model.lineHeight));
  warn(`${name} may overflow at its ${floor} pt minimum ` +
    `(${model.lines} estimated lines, ${available} available, ` +
    `about ${Math.floor(model.capacity)} characters per line): ` +
    `"${plain(value).slice(0, 70)}"`);
  return floor;
}

function textHeight(value, w, size, opts = {}) {
  return Math.ceil(estimate(value, w, size, opts).height + 2);
}

function tallest(items, getValue, w, size, opts = {}) {
  return Math.max(...items.map(item => textHeight(getValue(item), w, size, opts)));
}

function fitBullets(warn, name, items, w, h, range, gap) {
  const [floor, ceiling] = sizeRange(range);
  let lastHeight = 0;
  let hasLongWord = false;
  for (let size = ceiling; size >= floor; size -= 0.5) {
    const models = items.map(item => estimate(item, w - size - 5, size));
    lastHeight = models.reduce((sum, m) => sum + m.height, 0) +
      gap * (items.length - 1);
    hasLongWord = models.some(m => m.longest > m.capacity);
    if (lastHeight <= h + 0.75 && !hasLongWord) return size;
  }
  warn(`${name} may overflow at its ${floor} pt minimum ` +
    `(${Math.ceil(lastHeight)} pt needed, ${Math.floor(h)} pt available` +
    `${hasLongWord ? ", long unbroken word" : ""})`);
  return floor;
}

function defineLayouts(pres, P, footer) {
  const titles = new Map();
  const ph = (name, type, x, y, w, h, size, fg, bold = false) => ({
    placeholder: {
      options: {
        name, type, objectName: name, ...box(x, y, w, h),
        color: fg, fontSize: size, bold, margin: 0, align: "left", valign: "middle",
        fontFace: type === "title" || bold ? "+mj-lt" : "+mn-lt",
        paraSpaceBefore: 0, paraSpaceAfter: 0,
      },
      text: "",
    },
  });
  const masterText = (name, value, x, y, w, h, size, fg, extra = {}) => ({
    text: {
      text: rich(value, P, size),
      options: {
        ...box(x, y, w, h), objectName: name, isTextBox: true,
        fontSize: size, color: fg, margin: 0, align: "left", valign: "middle",
        paraSpaceBefore: 0, paraSpaceAfter: 0, ...extra,
      },
    },
  });

  for (const name of ["TITLE_DARK", "SECTION_DARK", "CONTENT", "CONTENT_DARK", "APPENDIX"]) {
    const dark = name.endsWith("_DARK");
    const cover = name === "TITLE_DARK";
    const section = name === "SECTION_DARK";
    const appendix = name === "APPENDIX";
    const objects = [];
    const regions = {};
    const region = (key, type, x, y, w, h, size, fg, bold) => {
      objects.push(ph(key, type, x, y, w, h, size, fg, bold));
      regions[key] = { w, h, size, bold, heading: type === "title" || bold };
    };
    if (cover) {
      region("title", "title", X, 114, 570, 136, 42, P.white, true);
      region("subtitle", "body", X, 260, 547, 76, 20, P.pale, false);
      region("byline", "body", X, 405, 550, 30, 16, P.white, true);
      region("date", "body", X, 439, 550, 26, 14, P.pale, false);
    } else if (section) {
      region("kicker", "body", X, 130, 560, 35, 20, P.amber, true);
      region("title", "title", X, 176, 590, 116, 40, P.white, true);
      region("subtitle", "body", X, 305, 570, 88, 19, P.pale, false);
    } else {
      region("title", "title", X, 25.2, appendix ? W - 116 : W, 64.8,
        30, dark ? P.white : P.ink, true);
      if (appendix) {
        objects.push(masterText("Appendix tag", "Appendix", 809, 39, 105, 31,
          12, P.ink, { bold: true, align: "center", fill: { color: P.highlight } }));
      }
      if (name === "CONTENT_DARK") {
        region("headline", "body", X, 108, W, 76, 29, P.white, true);
      }
    }
    if (!cover && !section) {
      objects.push(masterText("Deck footer", footer, X, FOOTER_Y, 810, 18,
        11, dark ? P.pale : P.muted));
    }
    const layout = {
      title: name,
      background: { color: dark ? P.ink : P.white },
      margin: [inch(Y), inch(45.6), inch(62), inch(X)],
      objects,
    };
    if (!cover && !section) {
      layout.slideNumber = {
        ...box(878.4, FOOTER_Y, 36, 18), fontSize: 10, margin: 0,
        color: dark ? P.pale : P.muted, align: "right",
        objectName: "Slide number",
      };
    }
    pres.defineSlideMaster(layout);
    titles.set(name, regions);
  }
  return titles;
}

const iconCache = new Map();

async function iconData(name, hex) {
  check(Object.hasOwn(icons, name) && typeof icons[name] === "function",
    `Unknown react-icons/fa6 icon "${name}"`);
  const key = `${name}:${hex}`;
  if (!iconCache.has(key)) {
    const svg = renderToStaticMarkup(React.createElement(icons[name], {
      size: 320, color: `#${hex}`,
    }));
    const png = await sharp(Buffer.from(svg, "utf8"))
      .resize(320, 320, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png().toBuffer();
    iconCache.set(key, "image/png;base64," + png.toString("base64"));
  }
  return iconCache.get(key);
}

function canvas(pres, slide, P, regions, warn) {
  const S = pres.ShapeType;
  let serial = 0;
  const objectName = name => `${++serial}. ${name}`;

  function placeholder(name, value) {
    const r = regions[name];
    check(r, `Layout has no placeholder "${name}"`);
    fitText(warn, name, value, r.w, r.h, r.size, {
      bold: r.bold, heading: r.heading,
    });
    slide.addText(rich(value, P, r.size), {
      placeholder: name, objectName: objectName(name),
    });
  }

  function text(name, value, x, y, w, h, range = SIZE.body, extra = {}) {
    required(value, name);
    check(w > 0 && h > 0, `Invalid text box for ${name}`);
    const { heading, mono, ...options } = extra;
    const size = fitText(warn, name, value, w, h, range, {
      mono, heading, bold: options.bold, wrap: options.wrap,
    });
    slide.addText(rich(value, P, size), {
      ...box(x, y, w, h), objectName: objectName(name), isTextBox: true,
      margin: 0, align: "left", valign: "middle", wrap: true,
      fontSize: size, fontFace: mono ? "Courier New" : heading ? "+mj-lt" : "+mn-lt",
      color: P.ink, paraSpaceBefore: 0, paraSpaceAfter: 0,
      ...options,
    });
    return size;
  }

  function heading(name, value, x, y, w, h, range = SIZE.cardHeading, fg = P.ink, extra = {}) {
    return text(name, value, x, y, w, h, range, {
      bold: true, heading: true, color: fg, ...extra,
    });
  }

  function shape(type, name, x, y, w, h, fill, extra = {}) {
    slide.addShape(type, {
      ...box(x, y, w, h), objectName: objectName(name),
      fill: { color: fill }, line: { color: fill, transparency: 100 },
      ...extra,
    });
  }

  function card(name, x, y, w, h, fill = P.card, extra = {}) {
    shape(S.roundRect, name, x, y, w, h, fill, {
      rectRadius: inch(Math.min(RADIUS, w / 2, h / 2)), ...extra,
    });
  }

  function dot(name, label, x, y, diameter = 40, fill = P.amber, fg = P.ink) {
    const value = typeof label === "number" ? String(label) : label;
    const length = [...plain(value)].length;
    const maximum = Math.min(23, diameter * 0.49);
    const range = length === 1 ? maximum :
      [14, Math.min(maximum, length === 2 ? 19 : 16)];
    shape(S.ellipse, name, x, y, diameter, diameter, fill);
    heading(`${name} badge`, value, x + 2, y, diameter - 4, diameter,
      range, fg, { align: "center", wrap: false });
  }

  function line(name, a, b, arrow = false, dashed = false, fg = P.grey, width = 1.7) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (Math.abs(dx) + Math.abs(dy) < 0.01) return;
    slide.addShape(S.line, {
      ...box(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(dx), Math.abs(dy)),
      objectName: objectName(name), flipH: dx < 0, flipV: dy < 0,
      line: {
        color: fg, width,
        ...(dashed ? { dashType: "dash" } : {}),
        ...(arrow ? { endArrowType: "triangle" } : {}),
      },
    });
  }

  function bullets(name, items, x, y, w, h, range = SIZE.body, fg = P.ink) {
    const runs = [];
    const gap = Math.min(12, Math.max(5, h / items.length * 0.16));
    const size = fitBullets(warn, name, items, w, h, range, gap);
    items.forEach((item, i) => {
      const parts = typeof item === "string" ?
        [{ text: item, options: {} }] : rich(item, P, size);
      parts.forEach((part, j) => runs.push({
        text: part.text,
        options: {
          ...part.options,
          fontSize: size,
          ...(j === 0 ? { bullet: { indent: size }, hanging: size * 0.25 } : {}),
          ...(j === parts.length - 1 && i < items.length - 1 ? { breakLine: true } : {}),
        },
      }));
    });
    slide.addText(runs, {
      ...box(x, y, w, h), objectName: objectName(name), isTextBox: true,
      fontFace: "+mn-lt", fontSize: size, color: fg, margin: 0,
      valign: "top", align: "left", paraSpaceAfter: gap, paraSpaceBefore: 0,
    });
    return size;
  }

  async function icon(name, x, y, size, dark) {
    slide.addImage({
      ...box(x, y, size, size), objectName: objectName(name),
      altText: name.replace(/^Fa/, "").replace(/([a-z])([A-Z])/g, "$1 $2"),
      data: await iconData(name, dark ? THEME.colors.lt1 : THEME.colors.dk1),
    });
  }

  return {
    pres, slide, P, S, warn, placeholder, text, heading, shape, card, dot,
    line, bullets, icon, objectName,
  };
}

// Reserve captions and credits before any content layout is measured.
function annotationLayout(s) {
  const cover = s.type === "title" || s.type === "section";
  let cursor = cover ? 532 : FOOTER_Y - BAND.footerGap;
  let captionY;
  let sourceY;

  if (s.source) {
    sourceY = cursor - BAND.sourceHeight;
    cursor = sourceY;
  }
  if (s.caption) {
    if (s.source) cursor -= BAND.between;
    captionY = cursor - BAND.captionHeight;
    cursor = captionY;
  }

  const bottom = s.caption || s.source
    ? Math.min(BOTTOM, cursor - BAND.contentGap)
    : BOTTOM;

  return { bottom, captionY, sourceY };
}

function contentBottom(s) {
  return annotationLayout(s).bottom;
}

function annotations(c, s) {
  const { text, card, P, warn } = c;
  const layout = annotationLayout(s);
  const dark = ["title", "section", "closing"].includes(s.type);

  if (s.caption) {
    const image = s.type === "image";
    const model = estimate(s.caption, W, SIZE.caption[0], { wrap: !image });
    check(model.lines <= 2,
      "Caption exceeds two lines at 14 pt. Move the extra explanation into notes");
    text("Caption", s.caption, X, layout.captionY, W, BAND.captionHeight,
      image ? [8, SIZE.caption[0]] : SIZE.caption, {
        italic: true,
        color: dark ? P.pale : P.muted,
        valign: "middle",
        ...(image ? { wrap: false, fit: "shrink" } : {}),
      });
  }
  if (s.source) {
    text("Source", s.source, X, layout.sourceY, W, BAND.sourceHeight,
      10, { color: dark ? P.pale : P.muted, wrap: false });
  }

  for (const [i, e] of (s.extras || []).entries()) {
    const tag = e.kind === "tag";
    const y = s.caption || s.source
      ? Math.min(e.y, layout.bottom - 24) : e.y;

    if (y !== e.y) {
      warn(`Annotation ${i + 1} moved up to clear the caption and source band`);
    }

    if (tag) card(`Annotation ${i + 1}`, e.x, y, e.w, 24, P.highlight);
    text(`Annotation ${i + 1} text`, e.text, e.x + (tag ? 8 : 0), y,
      e.w - (tag ? 16 : 0), 24, 11, {
        bold: tag, color: tag ? P.ink : dark ? P.pale : P.muted,
      });
  }
}

function plates(c, compact = false) {
  const { card, heading, P } = c;
  const w = compact ? 200 : 226;
  const h = compact ? 49 : 56;
  const left = compact ? 676 : 648;
  const top = compact ? 160 : 140;
  layers.forEach((layer, i) => {
    const x = left + i * 9;
    const y = top + (3 - i) * (h + 7);
    const style = toneStyle(layer, P);
    card(`${layer} plate`, x, y, w, h, style.fill, {
      line: { color: P.pale, width: 0.6, transparency: 45 },
    });
    heading(`${layer} label`, layer[0].toUpperCase() + layer.slice(1),
      x + 18, y, w - 36, h, compact ? 18 : 20, style.fg);
  });
}

function sliceText(value, start, end = plain(value).length) {
  if (typeof value === "string") return value.slice(start, end);
  let offset = 0;
  const result = [];
  for (const run of value) {
    const next = offset + run.text.length;
    if (next > start && offset < end) {
      const text = run.text.slice(Math.max(0, start - offset),
        Math.min(run.text.length, end - offset));
      if (text) result.push({ ...run, text });
    }
    offset = next;
  }
  return result.length ? result : "";
}

function badgeItem(item, field, index) {
  const original = item[field];
  const value = plain(original);
  const prefix = value.match(/^\s*([ST]\d{1,2})(?:\s*[:.)-]\s*|\s+)/i);
  const badge = item.badge ?? (prefix ? prefix[1] : index + 1);
  const badgeText = typeof badge === "number" ? String(badge) : plain(badge);
  let heading = original;

  if (item.badge !== undefined || prefix) {
    const escaped = badgeText.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = value.match(new RegExp(`^\\s*${escaped}(?:\\s*[:.)-]\\s*|\\s+)`, "i"));
    if (match && value.slice(match[0].length).trim()) {
      heading = sliceText(original, match[0].length);
    }
  }
  return { ...item, badge, [field]: heading };
}

function renderAgenda(c, s) {
  const { dot, card, text, heading, P } = c;
  const pitch = (contentBottom(s) - Y + 8) / s.items.length;
  const h = Math.min(78, pitch - 8);
  s.items.forEach((original, i) => {
    const item = badgeItem(original, "label", i);
    const y = Y + i * pitch + (pitch - h - 8) / 2;
    card(`Agenda row ${i + 1}`, X, y, W, h, P.card);
    const d = 42;
    dot("Topic", item.badge, X + 14, y + (h - d) / 2, d);
    heading("Topic name", item.label, X + 76, y, W - 230, h, SIZE.agendaLabel);
    const minutes = typeof item.minutes === "number" ? `${item.minutes} min` : item.minutes;
    text("Topic length", minutes, X + W - 139, y, 119, h, [16, 18],
      { color: P.muted, align: "right" });
  });
}

function sideCard(c, side, x, y, w, h) {
  const { card, heading, text, P } = c;
  card("Key number", x, y, w, h, P.ink);
  const top = y + (side.body ? 24 : 54);
  heading("Key figure", side.big, x + 21, top, w - 42, 70,
    [30, 47], P.amber);
  heading("Figure meaning", side.label, x + 21, top + 77, w - 42, 64,
    [18, 21], P.white, { valign: "top" });
  if (side.body) text("Figure detail", side.body, x + 21, top + 150,
    w - 42, h - 191, [14, 18], { color: P.pale, valign: "top" });
}

function renderStatement(c, s) {
  const { card, heading, text, P } = c;
  const w = s.side ? 561.6 : W;
  const h = 290;
  const y = Y + Math.min(30, (contentBottom(s) - Y - h) / 2);
  card("Main message", X, y, w, h, P.card);
  heading("Headline", s.headline, X + 27, y + 24, w - 54, 126,
    SIZE.statementHeadline);
  text("Explanation", s.body, X + 27, y + 164, w - 54, 101,
    SIZE.statementBody, { valign: "top", color: P.muted });
  if (s.side) sideCard(c, s.side, 633.6, y, 280.8, h);
}

function cardMetrics(items, w, maxH, compact, isStep = false) {
  const pad = compact ? 13 : w < 155 ? 12 : 17;
  const marker = compact ? 32 : isStep ? 42 : 43;
  const inner = w - 2 * pad;
  const headingWidth = compact ? inner - marker - 10 : inner;
  const headingRange = isStep ? SIZE.stepHeading : SIZE.cardHeading;
  const bodyRange = isStep ? SIZE.stepBody : SIZE.cardBody;
  const headOpts = { bold: true, heading: true };
  const markerGap = compact ? 0 : 13;
  const bodyGap = compact ? 8 : 10;
  const top = compact ? 0 : marker + markerGap;
  const available = maxH - 2 * pad - top - bodyGap;

  const headingFloor = tallest(items, item => item.heading,
    headingWidth, headingRange[0], headOpts);
  const headingIdeal = tallest(items, item => item.heading,
    headingWidth, headingRange[1], headOpts);
  const bodyFloor = tallest(items, item => item.body, inner, bodyRange[0]);
  const bodyIdeal = tallest(items, item => item.body, inner, bodyRange[1]);

  const minHeader = Math.max(compact ? marker : 0, headingFloor);
  const idealHeader = Math.max(compact ? marker : 0, headingIdeal);
  const headerH = Math.min(
    Math.max(minHeader, Math.min(idealHeader, available - bodyFloor)),
    Math.max(24, available - 19)
  );
  const preferredH = 2 * pad + top + headerH + bodyGap + bodyIdeal + 6;
  const minimumH = compact ? 112 : isStep ? 177 : 184;
  const h = compact ? maxH : Math.min(maxH, Math.max(minimumH, preferredH));
  const bodyH = h - 2 * pad - top - headerH - bodyGap;

  return {
    h, pad, marker, markerGap, bodyGap, headerH,
    inner, headingWidth, bodyH: Math.max(18, bodyH),
  };
}

async function renderCards(c, s) {
  const { card, dot, icon, heading, text, P } = c;
  const cols = s.columns ?? Math.min(3, s.cards.length);
  const rows = s.rows ?? Math.ceil(s.cards.length / cols);
  const gap = cols === 5 ? 14.4 : cols === 4 ? 16.6 : GAP;
  const w = (W - (cols - 1) * gap) / cols;
  const area = contentBottom(s) - Y;
  const compact = rows === 2;
  const rowGap = compact ? Math.max(GAP, Math.min(36, area - 2 * 151.2)) : 0;
  const maxH = compact ? Math.min(151.2, (area - rowGap) / 2) : area;
  const m = cardMetrics(s.cards, w, maxH, compact);
  const totalH = rows * m.h + (rows - 1) * rowGap;
  const top = Y + (area - totalH) / 2;

  for (const [i, item] of s.cards.entries()) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = X + col * (w + gap);
    const y = top + row * (m.h + rowGap);
    const tone = item.tone ?? "default";
    check(["default", "highlight", "dark", ...layers].includes(tone),
      `Unknown card tone "${tone}"`);
    const style = toneStyle(tone, P);
    const markerY = y + m.pad + (compact ? (m.headerH - m.marker) / 2 : 0);
    card(`Card ${i + 1}`, x, y, w, m.h, style.fill);

    if (item.icon) {
      await icon(item.icon, x + m.pad, markerY, m.marker, style.dark);
    } else {
      dot(`Card ${i + 1}`, i + 1, x + m.pad, markerY, m.marker,
        style.badgeFill, style.badgeText);
    }

    const hx = x + m.pad + (compact ? m.marker + 10 : 0);
    const hy = y + m.pad + (compact ? 0 : m.marker + m.markerGap);
    heading(`Card ${i + 1} heading`, item.heading, hx, hy,
      m.headingWidth, m.headerH, SIZE.cardHeading, style.fg);
    text(`Card ${i + 1} body`, item.body,
      x + m.pad, hy + m.headerH + m.bodyGap, m.inner, m.bodyH,
      SIZE.cardBody, { color: style.sub, valign: "top" });
  }
}

function renderSteps(c, s) {
  const { card, heading, text, dot, shape, S, P } = c;
  const steps = s.steps.map((step, i) => badgeItem(step, "heading", i));
  const n = steps.length;
  const gap = n >= 5 ? 25 : 39.6;
  const w = (W - (n - 1) * gap) / n;
  const area = contentBottom(s) - Y;
  const m = cardMetrics(steps, w, area, false, true);
  const y = Y + (area - m.h) / 2;

  steps.forEach((step, i) => {
    const x = X + i * (w + gap);
    const style = toneStyle(i === s.highlight && !layers.includes(step.tone)
      ? "highlight" : step.tone, P);
    card(`Step ${i + 1}`, x, y, w, m.h, style.fill,
      i === s.highlight ? { line: { color: P.amber, width: 2 } } : {});
    dot("Step", step.badge, x + m.pad, y + m.pad, m.marker,
      style.badgeFill, style.badgeText);
    const hy = y + m.pad + m.marker + m.markerGap;
    heading(`Step ${i + 1} heading`, step.heading,
      x + m.pad, hy, m.inner, m.headerH,
      SIZE.stepHeading, style.fg);
    text(`Step ${i + 1} body`, step.body,
      x + m.pad, hy + m.headerH + m.bodyGap, m.inner, m.bodyH,
      SIZE.stepBody, { color: style.sub, valign: "top" });
    if (i < n - 1) shape(S.rightArrow, "Next step", x + w + 4,
      y + m.h / 2 - 11, gap - 8, 22, P.grey);
  });
}

function rect(x, y, w, h) {
  return { x, y, w, h, r: x + w, b: y + h };
}

function intersects(a, b, pad = 0) {
  return a.x < b.r + pad && a.r > b.x - pad &&
    a.y < b.b + pad && a.b > b.y - pad;
}

function segmentRect(a, b, pad = 0) {
  return rect(Math.min(a.x, b.x) - pad, Math.min(a.y, b.y) - pad,
    Math.abs(a.x - b.x) + 2 * pad, Math.abs(a.y - b.y) + 2 * pad);
}

const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const PORT_GAP = 14;
const PORT_CORNER = 10;
const PORT_PRECISION = 10000;
const portRound = value => Math.round(value * PORT_PRECISION) / PORT_PRECISION;
const portClamp = (value, low, high) => Math.max(low, Math.min(high, value));

function nodeCenter(r) {
  return {
    x: portRound(r.x + r.w / 2),
    y: portRound(r.y + r.h / 2),
  };
}

// Incoming and outgoing edges share the same side reservations.
function nodeSides(r) {
  function side(name, axis, start, end, fixed, dx, dy) {
    const low = Math.ceil((start + PORT_CORNER) * PORT_PRECISION) / PORT_PRECISION;
    const high = Math.floor((end - PORT_CORNER) * PORT_PRECISION) / PORT_PRECISION;
    return {
      name, axis, start, end, fixed, dx, dy, low, high,
      center: portRound((start + end) / 2),
      requests: [],
      planned: new Map(),
      used: [],
    };
  }
  return {
    top: side("top", "x", r.x, r.r, r.y, 0, -1),
    right: side("right", "y", r.y, r.b, r.r, 1, 0),
    bottom: side("bottom", "x", r.x, r.r, r.b, 0, 1),
    left: side("left", "y", r.y, r.b, r.x, -1, 0),
  };
}

function preferredSides(a, b) {
  const ca = nodeCenter(a);
  const cb = nodeCenter(b);
  const xOverlap = Math.min(a.r, b.r) - Math.max(a.x, b.x);
  const yOverlap = Math.min(a.b, b.b) - Math.max(a.y, b.y);
  const vertical = cb.y >= ca.y ? ["bottom", "top"] : ["top", "bottom"];
  const horizontal = cb.x >= ca.x ? ["right", "left"] : ["left", "right"];

  if (xOverlap >= 2 * PORT_CORNER) return vertical;
  if (yOverlap >= 2 * PORT_CORNER) return horizontal;

  const xGap = Math.max(0, -xOverlap);
  const yGap = Math.max(0, -yOverlap);
  if (xGap === 0 && yGap > 0) return vertical;
  if (yGap === 0 && xGap > 0) return horizontal;
  return yGap >= xGap ? vertical : horizontal;
}

function sharedPortPosition(a, b) {
  if (a.axis !== b.axis) return undefined;
  const low = Math.max(a.low, b.low);
  const high = Math.min(a.high, b.high);
  if (low > high) return undefined;

  const aLength = a.end - a.start;
  const bLength = b.end - b.start;
  const centers = aLength <= bLength ? [a.center, b.center] : [b.center, a.center];
  for (const center of centers) {
    if (center >= low && center <= high) return center;
  }
  return portClamp(portRound((low + high) / 2), low, high);
}

function distributePorts(side) {
  if (!side.requests.length || side.low > side.high) return;
  const capacity = Math.floor((side.high - side.low + 0.00001) / PORT_GAP) + 1;
  const requests = side.requests.slice(0, capacity).sort((a, b) =>
    a.target - b.target || a.item.index - b.item.index);
  const count = requests.length;
  if (!count) return;

  const fullLength = side.end - side.start;
  const spacing = count === 1 ? 0 :
    Math.max(PORT_GAP, Math.min(fullLength / count,
      (side.high - side.low) / (count - 1)));
  const first = side.center - (count - 1) * spacing / 2;
  const positions = requests.map((request, i) => {
    const target = request.projected;
    const separated = target !== undefined && requests.every((other, j) =>
      i === j || other.projected === undefined ||
      Math.abs(other.projected - target) >= PORT_GAP - 0.00001);
    return separated ? target : first + i * spacing;
  });

  let previous = side.low - PORT_GAP;
  for (let i = 0; i < count; i++) {
    const low = Math.max(side.low, previous + PORT_GAP);
    const high = side.high - (count - i - 1) * PORT_GAP;
    const position = portRound(portClamp(positions[i], low, high));
    side.planned.set(requests[i].item, position);
    previous = position;
  }
}

function planPorts(edges) {
  const sides = new Map();
  const preferred = new Map();

  function sidesFor(r) {
    if (!sides.has(r)) sides.set(r, nodeSides(r));
    return sides.get(r);
  }

  for (const item of edges) {
    const from = item.a.r;
    const to = item.b.r;
    const [fromName, toName] = preferredSides(from, to);
    const start = sidesFor(from)[fromName];
    const end = sidesFor(to)[toName];
    const projected = sharedPortPosition(start, end);
    const ca = nodeCenter(from);
    const cb = nodeCenter(to);

    start.requests.push({
      item, target: cb[start.axis], projected,
    });
    end.requests.push({
      item, target: ca[end.axis], projected,
    });
    preferred.set(item, { start, end });
  }

  for (const node of sides.values()) {
    for (const side of Object.values(node)) distributePorts(side);
  }
  return { sides, preferred };
}

function freePortIntervals(side) {
  if (side.low > side.high) return [];
  const used = [...side.used].sort((a, b) => a - b);
  const intervals = [];
  let low = side.low;
  for (const position of used) {
    const high = portRound(position - PORT_GAP);
    if (high >= low) intervals.push([low, high]);
    low = Math.max(low, portRound(position + PORT_GAP));
  }
  if (low <= side.high) intervals.push([low, side.high]);
  return intervals;
}

function makePort(side, position, penalty) {
  return {
    x: side.axis === "x" ? position : side.fixed,
    y: side.axis === "y" ? position : side.fixed,
    dx: side.dx,
    dy: side.dy,
    side,
    position,
    penalty,
  };
}

function availablePorts(plan, item, atStart, expanded = false) {
  const own = atStart ? item.a.r : item.b.r;
  const other = atStart ? item.b.r : item.a.r;
  const sides = plan.sides.get(own);
  const preferred = plan.preferred.get(item);
  const preferredSide = atStart ? preferred.start : preferred.end;
  const otherCenter = nodeCenter(other);
  const result = [];

  for (const side of Object.values(sides)) {
    const intervals = freePortIntervals(side);
    if (!intervals.length) continue;

    const planned = side.planned.get(item);
    const projection = otherCenter[side.axis];
    const inside = projection >= side.low && projection <= side.high;
    const desired = planned ?? (inside ? projection : side.center);
    const pending = [...side.planned.entries()]
      .filter(([edge]) => edge !== item)
      .map(([, position]) => position);
    const candidates = new Map();

    function add(position) {
      const p = portRound(position);
      if (p < side.low || p > side.high) return;
      if (side.used.some(used => Math.abs(used - p) < PORT_GAP - 0.00001)) return;

      const reserved = pending.some(otherPosition =>
        Math.abs(otherPosition - p) < PORT_GAP - 0.00001);
      const deviation = Math.abs(p - desired);
      const penalty = (side === preferredSide ? 0 : 19) +
        deviation * 0.22 + (reserved ? 85 : 0);
      const existing = candidates.get(p);
      if (!existing || penalty < existing.penalty) {
        candidates.set(p, makePort(side, p, penalty));
      }
    }

    for (const [low, high] of intervals) {
      add(portClamp(desired, low, high));
      if (expanded) {
        add(portClamp(side.center, low, high));
        add(portClamp(projection, low, high));
        add((low + high) / 2);
        add(low);
        add(high);
        for (const reserved of pending) {
          if (reserved - PORT_GAP >= low && reserved - PORT_GAP <= high) {
            add(reserved - PORT_GAP);
          }
          if (reserved + PORT_GAP >= low && reserved + PORT_GAP <= high) {
            add(reserved + PORT_GAP);
          }
        }
      }
    }

    const ordered = [...candidates.values()].sort((a, b) =>
      a.penalty - b.penalty || a.position - b.position);
    result.push(...ordered.slice(0, expanded ? 6 : 1));
  }

  return result.sort((a, b) => a.penalty - b.penalty);
}

function occupyPorts(plan, item, route) {
  route.start.side.used.push(route.start.position);
  route.end.side.used.push(route.end.position);
  const preferred = plan.preferred.get(item);
  preferred.start.planned.delete(item);
  preferred.end.planned.delete(item);
}

function edgeLength(item) {
  const a = item.a.r;
  const b = item.b.r;
  const dx = Math.max(0, a.x - b.r, b.x - a.r);
  const dy = Math.max(0, a.y - b.b, b.y - a.b);
  return dx + dy;
}

function flowTracks(start, length, count, used, gap, emptySize, before, after) {
  const occupied = used.filter(Boolean).length;
  const empty = count - occupied;
  const reserved = before.reduce((sum, n) => sum + n, 0) +
    after.reduce((sum, n) => sum + n, 0);
  const free = length - (count - 1) * gap - reserved;
  check(occupied > 0 && free > 0, "Flow grid has no room for nodes");
  const emptyTrack = Math.min(emptySize, free / count);
  const fullTrack = (free - empty * emptyTrack) / occupied;
  const tracks = [];
  let position = start;

  for (let i = 0; i < count; i++) {
    const size = used[i] ? fullTrack : emptyTrack;
    const outerStart = position;
    const innerStart = outerStart + before[i];
    const innerEnd = innerStart + size;
    const outerEnd = innerEnd + after[i];
    tracks.push({ outerStart, innerStart, innerEnd, outerEnd });
    position = outerEnd + gap;
  }
  return tracks;
}

function flowColumnWidth(nodes) {
  const naturalWidth = (value, size, factor) =>
    Math.max(...plain(value).split(/\r?\n/).map(line =>
      characterUnits(line) * size * factor));

  let widest = 0;
  for (const { n } of nodes.values()) {
    widest = Math.max(widest, naturalWidth(n.label, SIZE.nodeLabel[1], 0.55));
    if (n.sub) {
      widest = Math.max(widest, naturalWidth(n.sub, SIZE.nodeSub[1], 0.48));
    }
  }
  return Math.max(200, Math.ceil(widest * 1.6), Math.ceil(widest + 2 * FLOW.padding));
}

// Measure every node at its final font size before choosing a common height.
function measureFlowNode(n, slot, columnWidth) {
  const w = Math.min(slot.w, columnWidth ?? slot.w);
  const pad = FLOW.padding;
  const inner = w - 2 * pad;
  check(inner > 0, `Node "${plain(n.id)}" has no room for text`);

  const labelModel = estimate(n.label, inner, SIZE.nodeLabel[0],
    { bold: true, heading: true });
  const subModel = n.sub ? estimate(n.sub, inner, SIZE.nodeSub[0]) : null;
  const labelH = Math.ceil(labelModel.height + 2);
  const subH = subModel ? Math.ceil(subModel.height + 2) : 0;
  const gap = n.sub ? FLOW.textGap : 0;
  const blockH = labelH + gap + subH;

  return {
    w,
    pad,
    inner,
    labelH,
    subH,
    gap,
    blockH,
    minimumH: blockH + 2 * pad,
    subLines: subModel?.lines ?? 0,
  };
}

function flowNodeLayout(node, commonHeight) {
  const { slot, metrics } = node;
  const { w, pad, inner, labelH, subH, gap, blockH } = metrics;
  const r = rect(
    slot.x + (slot.w - w) / 2,
    slot.y + (slot.h - commonHeight) / 2,
    w,
    commonHeight
  );

  return {
    r, pad, inner, labelH, subH, gap,
    top: (commonHeight - blockH) / 2,
  };
}

// Try direct and elbow routes first, then channels alongside occupied cells.
function routeEdge(item, plan, obstacles, previous, bounds, expanded = false) {
  const from = item.a.r;
  const to = item.b.r;
  const label = item.edge.label;
  const starts = availablePorts(plan, item, true, expanded);
  const ends = availablePorts(plan, item, false, expanded);
  if (!starts.length || !ends.length) return undefined;

  const xs = new Set([bounds.x + 3, bounds.r - 3]);
  const ys = new Set([bounds.y + 3, bounds.b - 3]);
  for (const r of obstacles) {
    const clearance = r.edgeLabel ? 10 : 8;
    xs.add(r.x - clearance);
    xs.add(r.r + clearance);
    ys.add(r.y - clearance);
    ys.add(r.b + clearance);
  }
  for (const old of previous) {
    if (old.h > old.w) {
      xs.add(old.x - 8);
      xs.add(old.r + 8);
    } else {
      ys.add(old.y - 8);
      ys.add(old.b + 8);
    }
  }

  let best;
  const labelW = label ? Math.max(34, characterUnits(plain(label)) * 5.9 + 14) : 0;
  const labelH = 20;
  const inside = r => r.x >= bounds.x && r.r <= bounds.r &&
    r.y >= bounds.y && r.b <= bounds.b;

  function consider(path) {
    const pts = [];
    for (const p of path) {
      if (pts.length && distance(pts.at(-1), p) < 0.00001) {
        if (p.side) pts[pts.length - 1] = p;
        continue;
      }
      if (pts.length >= 2) {
        const a = pts.at(-2);
        const b = pts.at(-1);
        if ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y)) {
          if (distance(a, p) < distance(a, b) + distance(b, p) - 0.00001) return;
          pts.pop();
        }
      }
      pts.push(p);
    }
    if (pts.length < 2) return;

    const start = pts[0];
    const end = pts.at(-1);
    if (!start.side || !end.side) return;
    const outward = (p, q) => (q.x - p.x) * p.dx + (q.y - p.y) * p.dy;
    if (outward(start, pts[1]) < 6 || outward(end, pts.at(-2)) < 8) return;

    const segments = [];
    let length = 0;
    let cost = (pts.length - 2) * 23 + start.penalty + end.penalty;
    if (best && cost + distance(start, end) >= best.cost) return;

    for (let j = 1; j < pts.length; j++) {
      const a = pts[j - 1];
      const b = pts[j];
      if (a.x !== b.x && a.y !== b.y) return;
      const lineBox = segmentRect(a, b, 0.6);
      if (!inside(lineBox)) return;
      if (obstacles.some(r => {
        if ((r === from && j === 1) || (r === to && j === pts.length - 1)) return false;
        return intersects(lineBox, r, r.edgeLabel ? 8 : 3);
      })) return;

      for (const old of previous) {
        if (!intersects(lineBox, old, 1)) continue;
        const parallel = (lineBox.w > lineBox.h) === (old.w > old.h);
        if (parallel) {
          const overlap = Math.max(Math.min(lineBox.r, old.r) - Math.max(lineBox.x, old.x),
            Math.min(lineBox.b, old.b) - Math.max(lineBox.y, old.y));
          if (overlap > 4) return;
        }
        cost += 80;
      }

      for (let k = 0; k < segments.length - 1; k++) {
        if (intersects(lineBox, segments[k].lineBox, 0.5)) return;
      }

      const len = distance(a, b);
      segments.push({ a, b, len, offset: length, lineBox });
      length += len;
    }
    cost += length;
    if (best && cost >= best.cost) return;

    let labelBox;
    if (label) {
      let penalty = Infinity;
      for (const seg of segments) {
        const horizontal = seg.a.y === seg.b.y;
        const half = horizontal ? labelW / 2 : labelH / 2;
        if (seg.len < 2 * half + 18) continue;
        const target = (length / 2 - seg.offset) / seg.len;
        for (const position of [target, 0.5, 0.35, 0.65, 0.25, 0.75, 0.15, 0.85]) {
          const t = Math.min(1 - (half + 11) / seg.len,
            Math.max((half + 7) / seg.len, position));
          const x = seg.a.x + (seg.b.x - seg.a.x) * t;
          const y = seg.a.y + (seg.b.y - seg.a.y) * t;
          const candidate = rect(x - labelW / 2, y - labelH / 2, labelW, labelH);

          if (!inside(candidate) ||
            obstacles.some(r => intersects(candidate, r, r.edgeLabel ? 8 : 4)) ||
            previous.some(r => intersects(candidate, r, 8)) ||
            segments.some(other => other !== seg &&
              intersects(candidate, other.lineBox, 6))) continue;

          const p = Math.abs(seg.offset + t * seg.len - length / 2);
          if (p < penalty) {
            penalty = p;
            labelBox = candidate;
          }
        }
      }
      if (!labelBox) return;
      cost += penalty * 0.4;
    }
    if (!best || cost < best.cost) {
      best = { cost, segments, labelBox, start, end };
    }
  }

  for (const a of starts) {
    for (const b of ends) {
      if (a.x === b.x || a.y === b.y) consider([a, b]);
    }
  }

  const minimum = edgeLength(item);
  if (best && best.cost <= minimum + 0.001) return best;

  for (const a of starts) {
    for (const b of ends) {
      const lowerBound = distance(a, b) + a.penalty + b.penalty;
      if (best && lowerBound + 23 >= best.cost) continue;

      consider([a, { x: a.x, y: b.y }, b]);
      consider([a, { x: b.x, y: a.y }, b]);

      if (best && lowerBound + 46 >= best.cost) continue;

      for (const x of [...xs, (a.x + b.x) / 2]) {
        consider([a, { x, y: a.y }, { x, y: b.y }, b]);
      }
      for (const y of [...ys, (a.y + b.y) / 2]) {
        consider([a, { x: a.x, y }, { x: b.x, y }, b]);
      }
    }
  }

  if (!best) {
    for (const a of starts) {
      for (const b of ends) {
        const p = { x: a.x + 10 * a.dx, y: a.y + 10 * a.dy };
        const q = { x: b.x + 10 * b.dx, y: b.y + 10 * b.dy };
        for (const x of xs) {
          consider([a, p, { x, y: p.y }, { x, y: q.y }, q, b]);
        }
        for (const y of ys) {
          consider([a, p, { x: p.x, y }, { x: q.x, y }, q, b]);
        }
      }
    }
  }
  return best;
}

function routeFlowAttempt(edges, fixedObstacles, area) {
  const plan = planPorts(edges);
  const obstacles = [...fixedObstacles];
  const previous = [];
  const paths = [];

  for (const item of edges) {
    let route = routeEdge(item, plan, obstacles, previous, area);
    if (!route) {
      route = routeEdge(item, plan, obstacles, previous, area, true);
    }
    if (!route) return { failed: item };

    occupyPorts(plan, item, route);
    if (route.labelBox) {
      route.labelBox.edgeLabel = true;
      obstacles.push(route.labelBox);
    }
    previous.push(...route.segments.map(seg => seg.lineBox));
    paths.push({ edge: item.edge, route, index: item.index });
  }
  return { paths };
}

function routeFlowEdges(edges, obstacles, area) {
  const labeledFirst = [...edges].sort((a, b) =>
    Number(Boolean(b.edge.label)) - Number(Boolean(a.edge.label)) ||
    a.index - b.index);

  const first = routeFlowAttempt(labeledFirst, obstacles, area);
  if (first.paths) return first.paths;

  const shortestFirst = [...edges].sort((a, b) =>
    edgeLength(a) - edgeLength(b) ||
    distance(nodeCenter(a.a.r), nodeCenter(a.b.r)) -
      distance(nodeCenter(b.a.r), nodeCenter(b.b.r)) ||
    b.index - a.index);

  const second = routeFlowAttempt(shortestFirst, obstacles, area);
  if (second.paths) return second.paths;

  const describe = item => `${plain(item.edge.from)} -> ${plain(item.edge.to)}`;
  const failed = describe(second.failed);
  const original = describe(first.failed);
  const detail = failed === original ? "" : ` The first order also failed on ${original}.`;
  const error = new Error(`No clean route for ${failed} after trying both edge orders.` +
    detail + " Leave an empty grid cell, shorten the label or move a node");
  error.code = "FLOW_ROUTE";
  throw error;
}

// Retry with a little more connector clearance while keeping all node heights equal.
function placeAndRouteFlow(nodes, edges, fixedObstacles, area) {
  const all = [...nodes.values()];
  const slotLimit = Math.min(...all.map(node => node.slot.h));
  const tallestBlock = Math.max(...all.map(node => node.metrics.blockH));
  const requiredHeight = tallestBlock + 2 * FLOW.padding;
  const preferredHeight = Math.max(
    FLOW.preferredHeight,
    requiredHeight,
    Math.ceil(tallestBlock * FLOW.heightFactor)
  );
  const commonHeight = Math.min(slotLimit, preferredHeight);
  const minimumHeight = Math.min(commonHeight, requiredHeight);
  const heights = [...new Set([
    commonHeight,
    Math.max(minimumHeight, commonHeight - 12),
    Math.max(minimumHeight, commonHeight - 24),
    minimumHeight,
  ])];

  let lastError;
  for (const height of heights) {
    const obstacles = [...fixedObstacles];
    for (const node of all) {
      const layout = flowNodeLayout(node, height);
      const r = layout.r;
      check(!obstacles.some(other => intersects(other, r)),
        `Flow node "${plain(node.n.id)}" overlaps a node or group title`);
      node.layout = layout;
      node.r = r;
      obstacles.push(r);
    }

    try {
      return routeFlowEdges(edges, obstacles, area);
    } catch (error) {
      if (error.code !== "FLOW_ROUTE") throw error;
      lastError = error;
    }
  }
  throw lastError;
}

function renderFlow(c, s) {
  const { card, text, heading, line, P, warn } = c;
  const cols = integer(s.cols ?? 6, "cols", 1, 8);
  const rows = integer(s.rows ?? 4, "rows", 1, 5);
  const area = rect(X, Y, W, contentBottom(s) - Y);
  const groups = [];
  const obstacles = [];
  const nodes = new Map();
  const usedCols = Array(cols).fill(false);
  const usedRows = Array(rows).fill(false);
  const colBefore = Array(cols).fill(0);
  const colAfter = Array(cols).fill(0);
  const rowBefore = Array(rows).fill(0);
  const rowAfter = Array(rows).fill(0);

  for (const [i, g] of (s.groups || []).entries()) {
    fields(g, "label", `groups[${i}].`);
    list(g.cols, `groups[${i}].cols`, 2, 2);
    list(g.rows, `groups[${i}].rows`, 2, 2);
    const a = integer(g.cols[0], "group first column", 0, cols - 1);
    const b = integer(g.cols[1], "group last column", a, cols - 1);
    const d = integer(g.rows[0], "group first row", 0, rows - 1);
    const e = integer(g.rows[1], "group last row", d, rows - 1);
    check(!groups.some(other =>
      a <= other.b && b >= other.a && d <= other.e && e >= other.d),
    "Flow groups must occupy separate grid areas");
    groups.push({ a, b, d, e, g });
    colBefore[a] = 8;
    colAfter[b] = 8;
    rowBefore[d] = 24;
    rowAfter[e] = 8;
  }

  const occupiedCells = new Set();
  for (const [i, n] of s.nodes.entries()) {
    const id = plain(n.id);
    check(!nodes.has(id), `Duplicate flow node id "${id}"`);
    const col = integer(n.col, `nodes[${i}].col`, 0, cols - 1);
    const row = integer(n.row, `nodes[${i}].row`, 0, rows - 1);
    const w = integer(n.w ?? 1, `nodes[${i}].w`, 1, cols - col);
    const h = integer(n.h ?? 1, `nodes[${i}].h`, 1, rows - row);
    for (let j = col; j < col + w; j++) usedCols[j] = true;
    for (let j = row; j < row + h; j++) usedRows[j] = true;
    for (let a = col; a < col + w; a++) {
      for (let b = row; b < row + h; b++) {
        const cell = `${a},${b}`;
        check(!occupiedCells.has(cell),
          `Flow node "${id}" overlaps another node at column ${a}, row ${b}`);
        occupiedCells.add(cell);
      }
    }
    nodes.set(id, { n, col, row, w, h, style: toneStyle(n.tone, P) });
  }

  const xTracks = flowTracks(X, W, cols, usedCols,
    cols >= 7 ? 18 : GAP, 44, colBefore, colAfter);
  const yTracks = flowTracks(Y, area.h, rows, usedRows,
    rows >= 4 ? 18 : GAP, 45, rowBefore, rowAfter);

  for (const group of groups) {
    const { a, b, d, e, g } = group;
    const x = xTracks[a].outerStart;
    const y = yTracks[d].outerStart;
    const r = rect(x, y, xTracks[b].outerEnd - x, yTracks[e].outerEnd - y);
    const style = toneStyle(g.tone, P);
    card("Flow group", r.x, r.y, r.w, r.h, style.fill, {
      fill: { color: style.fill, transparency: style.dark || g.tone === "gold" ? 88 : 24 },
    });
    const label = rect(r.x + 9, r.y + 2,
      Math.min(r.w - 18, characterUnits(plain(g.label)) * 6.4 + 12), 19);
    text("Group name", g.label, label.x, label.y, label.w, label.h,
      11, { color: P.ink, bold: true });
    group.r = r;
    obstacles.push(label);
  }

  const firstNode = nodes.values().next().value;
  const singleColumn = [...nodes.values()].every(node =>
    node.col === firstNode.col && node.w === firstNode.w);
  const columnWidth = singleColumn ? flowColumnWidth(nodes) : undefined;

  for (const [id, node] of nodes.entries()) {
    const { col, row, w, h } = node;
    const x = xTracks[col].innerStart;
    const y = yTracks[row].innerStart;
    const slot = rect(x, y,
      xTracks[col + w - 1].innerEnd - x,
      yTracks[row + h - 1].innerEnd - y);
    check(slot.h >= 26 && slot.w >= 48,
      `Node "${id}" is too small. Use fewer rows or span cells`);

    node.slot = slot;
    node.metrics = measureFlowNode(node.n, slot, columnWidth);
    if (node.metrics.subLines > 2) {
      warn(`Node "${id}" description needs ${node.metrics.subLines} lines at 14 pt. ` +
        "Shorten it or give the node more width");
    }
  }

  const edges = s.edges.map((edge, i) => {
    fields(edge, "from to", `edges[${i}].`);
    const a = nodes.get(plain(edge.from));
    const b = nodes.get(plain(edge.to));
    check(a && b && a !== b, `Invalid flow edge ${plain(edge.from)} -> ${plain(edge.to)}`);
    return { edge, a, b, index: i };
  });

  const paths = placeAndRouteFlow(nodes, edges, obstacles, area);

  for (const { edge, route } of paths) {
    route.segments.forEach((seg, i) => line(
      `${plain(edge.from)} to ${plain(edge.to)}`, seg.a, seg.b,
      i === route.segments.length - 1, edge.dashed, P.grey, FLOW.connectorWidth));
  }

  for (const { n, r, layout, style, metrics } of nodes.values()) {
    const id = plain(n.id);
    const { pad, inner, labelH, subH, gap, top } = layout;
    check(metrics.blockH <= r.h + 0.75,
      `Node "${id}" cannot fit at 17 pt and 14 pt. Use fewer rows or shorten its text`);
    if (top < FLOW.padding - 0.75) {
      warn(`Node "${id}" has less than 12 pt vertical padding. ` +
        "Use fewer rows or shorten its text");
    }

    card(`Node ${id}`, r.x, r.y, r.w, r.h, style.fill);
    heading(`Node ${id} label`, n.label,
      r.x + pad, r.y + top, inner, labelH, SIZE.nodeLabel, style.fg);
    if (n.sub) {
      text(`Node ${id} detail`, n.sub,
        r.x + pad, r.y + top + labelH + gap, inner, subH,
        SIZE.nodeSub, { color: style.sub });
    }
  }

  for (const { edge, route } of paths) {
    const r = route.labelBox;
    if (r) text("Edge label", edge.label, r.x, r.y, r.w, r.h, [11, 12],
      { align: "center", fill: { color: P.white }, color: P.ink });
  }
}

const layerHex = layers.map((_, i) => THEME.colors[`accent${i + 3}`]);
const chartGreys = ["8C99A6", "B0BBC5", "758391", "C9D2DA", "5E6B78"];

function layerChartColor(name, i) {
  const index = layers.indexOf(plain(name).trim().toLowerCase());
  return layerHex[index >= 0 ? index : i % layerHex.length];
}

function chartMaximum(spec) {
  if (spec.kind === "stacked") {
    return Math.max(...spec.categories.map((_, i) =>
      spec.series.reduce((sum, series) => sum + series.values[i], 0)));
  }
  return Math.max(...spec.series.flatMap(series => series.values));
}

function barScale(spec) {
  const maximum = chartMaximum(spec);
  const basis = maximum > 0 ? maximum : 1;
  const magnitude = 10 ** Math.floor(Math.log10(basis));
  const increment = magnitude / 10;
  const axisMax = spec.axisMax ??
    Number((Math.ceil(basis * 1.1 / increment - 1e-9) * increment).toPrecision(12));
  const rawUnit = axisMax / 7;
  const power = 10 ** Math.floor(Math.log10(rawUnit));
  const unit = [1, 2, 2.5, 5, 10].find(n => n * power >= rawUnit - 1e-12) ?? 10;
  const majorUnit = spec.majorUnit ?? Number((unit * power).toPrecision(12));
  return { axisMax, majorUnit };
}

function chartColors(spec, labels, series) {
  const ring = spec.kind === "doughnut";
  const multiple = series.length > 1;
  const byCategory = ring || (!multiple && spec.kind !== "line");
  const names = byCategory ? labels : series.map(item => item.name);

  if (spec.layerTones) {
    return names.map((name, i) => {
      if (byCategory && spec.highlight === i) return THEME.colors.accent1;
      return layerChartColor(name, i);
    });
  }

  if (byCategory) {
    const focus = spec.highlight ?? 0;
    let greyIndex = 0;
    return names.map((_, i) => {
      if (i === focus) return THEME.colors.accent1;
      if (!ring) return THEME.colors.accent2;
      return chartGreys[greyIndex++ % chartGreys.length];
    });
  }

  if (spec.highlight !== undefined) {
    return names.map((_, i) => chartGreys[i % chartGreys.length]);
  }

  return names.map((_, i) =>
    i === 0 ? THEME.colors.accent1 : chartGreys[(i - 1) % chartGreys.length]);
}

function renderChart(c, s, chartEdits) {
  const { pres, slide, P, objectName, warn } = c;
  const spec = s.chart;
  const labels = spec.categories.map(v => plain(v));
  const series = spec.series.map(item => ({
    name: plain(item.name), labels: [...labels], values: [...item.values],
  }));
  const multi = series.length > 1;
  const ring = spec.kind === "doughnut";
  const stacked = spec.kind === "stacked";
  const horizontal = spec.kind === "barH";
  const line = spec.kind === "line";
  const bar = !ring && !line;
  const w = s.side ? 561.6 : W;
  const h = contentBottom(s) - Y;
  const singleBar = !multi && bar;
  const colors = chartColors(spec, labels, series);
  const chartType = ring ? pres.ChartType.doughnut :
    line ? pres.ChartType.line : pres.ChartType.bar;
  const format = spec.valueFormat || "#,##0.##";
  const title = spec.unit ? plain(spec.unit) : multi ? "Values" : series[0].name;
  const inside = stacked || ring;
  const scale = bar ? barScale(spec) : null;
  const labelSize = inside ? 15 : 16;

  const options = {
    ...box(X, Y, w, h),
    objectName: objectName(`Chart ${spec.kind}`),
    showTitle: true,
    title,
    titleFontFace: "+mn-lt",
    titleFontSize: 15,
    titleColor: P.muted,
    titleBold: true,
    showLegend: multi || ring,
    legendPos: ring ? "r" : "b",
    legendFontFace: "+mn-lt",
    legendFontSize: 13,
    legendColor: P.muted,
    showValue: true,
    showPercent: false,
    showLabel: false,
    dataLabelFormatCode: format,
    dataLabelFormatBold: true,
    dataLabelColor: P.ink,
    dataLabelFormatFontFace: "+mn-lt",
    dataLabelFormatFontSize: labelSize,
    dataLabelPosition: inside ? "ctr" : line ? "t" : "outEnd",
    chartColors: [...colors],
    catAxisLabelFontFace: "+mn-lt",
    valAxisLabelFontFace: "+mn-lt",
    catAxisTitleFontFace: "+mn-lt",
    valAxisTitleFontFace: "+mn-lt",
    catAxisLabelFontSize: 14,
    valAxisLabelFontSize: 13,
    catAxisLabelColor: P.muted,
    valAxisLabelColor: P.muted,
    catAxisLineShow: bar,
    catAxisLineColor: THEME.colors.accent2,
    catAxisLineSize: 0.75,
    valAxisLineShow: false,
    catAxisMajorTickMark: "none",
    valAxisMajorTickMark: "none",
    catAxisMinorTickMark: "none",
    valAxisMinorTickMark: "none",
    valAxisLabelFormatCode: format,
    catAxisLabelRotate: 0,
    showCatAxisTitle: false,
    showValAxisTitle: false,
    catGridLine: { style: "none" },
    valGridLine: bar
      ? { style: "none" }
      : { color: "D9DEE3", size: 0.75, style: "solid" },
    showBorder: false,
    showMarker: line,
  };

  if (ring) {
    options.holeSize = 60;
  } else if (line) {
    options.lineSize = 2.5;
    options.lineDataSymbol = "circle";
    options.lineDataSymbolSize = 6;
    options.lineSmooth = false;
    if (spec.axisMax !== undefined) options.valAxisMaxVal = spec.axisMax;
    if (spec.majorUnit !== undefined) options.valAxisMajorUnit = spec.majorUnit;
  } else {
    options.barDir = horizontal ? "bar" : "col";
    options.barGrouping = stacked ? "stacked" : "clustered";
    options.gapSizePct = 68;
    options.overlap = stacked ? 100 : 0;
    options.valAxisMinVal = 0;
    options.valAxisMaxVal = scale.axisMax;
    options.valAxisMajorUnit = scale.majorUnit;
    options.valAxisLabelPos = "none";
    if (singleBar) options.invertedColors = [...colors];
  }

  if (!horizontal && !ring) {
    const maxChars = Math.floor((w - 65) / labels.length / 7);
    labels.forEach((label, i) => {
      if (label.length > maxChars * 2) warn(`Chart category ${i + 1} may wrap excessively`);
    });
  }
  if (stacked && series.some(row => row.values.some(v => v === 0))) {
    warn("Stacked chart has zero segments. Check the placement of zero labels");
  }

  slide.addChart(chartType, series, options);
  chartEdits.push({
    zero: bar,
    labelSize,
    inside,
    darkBackground: inside && colors.some(hex =>
      contrastRatio(hex, THEME.colors.dk1) < 3),
    highlight: spec.highlight !== undefined && (multi || line)
      ? { index: spec.highlight, line, stacked } : null,
  });
  if (s.side) sideCard(c, s.side, 633.6, Y, 280.8, h);
}

// Native point overrides keep the chart and its embedded workbook editable.
function highlightChartXml(xml, edit) {
  const amber = '<a:solidFill><a:schemeClr val="accent1"/></a:solidFill>';
  const ink = '<a:solidFill><a:schemeClr val="tx1"/></a:solidFill>';
  let found = 0;
  const result = xml.replace(/<c:ser>[\s\S]*?<\/c:ser>/g, series => {
    found++;
    const pointStyle = edit.line
      ? `<c:marker><c:symbol val="circle"/><c:size val="10"/><c:spPr>${amber}` +
        `<a:ln w="12700">${ink}</a:ln></c:spPr></c:marker>`
      : `<c:spPr>${amber}<a:ln w="12700">${ink}</a:ln></c:spPr>`;
    const point = `<c:dPt><c:idx val="${edit.index}"/>${pointStyle}</c:dPt>`;
    series = series.replace(/<c:dPt>[\s\S]*?<\/c:dPt>/g, value =>
      value.includes(`<c:idx val="${edit.index}"`) ? "" : value);
    const anchor = /<c:(?:dLbls|trendline|errBars|cat|val|smooth|extLst)\b/;
    check(anchor.test(series), "Cannot locate the native chart point insertion position");
    series = series.replace(anchor, match => point + match);
    if (edit.stacked) {
      const label = `<c:dLbl><c:idx val="${edit.index}"/>` +
        `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr>` +
        `<a:defRPr sz="1500" b="1">${ink}<a:latin typeface="+mn-lt"/></a:defRPr>` +
        `</a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>` +
        `<c:dLblPos val="ctr"/><c:showVal val="1"/></c:dLbl>`;
      if (series.includes("<c:dLbls>")) {
        series = series.replace("<c:dLbls>", "<c:dLbls>" + label);
      } else {
        series = series.replace(/<c:(?:trendline|errBars|cat|val)\b/,
          match => `<c:dLbls>${label}</c:dLbls>` + match);
      }
    }
    return series;
  });
  check(found > 0, "Cannot find native chart series to highlight");
  return result;
}

// Retain the value axis for scaling while hiding its numeric tick labels.
function zeroBarAxisXml(xml) {
  let axes = 0;
  let result = xml.replace(/<c:valAx\b[^>]*>[\s\S]*?<\/c:valAx>/g, axis => {
    axes++;
    check(/<c:scaling\b/.test(axis), "Bar chart value axis has no scaling element");

    axis = axis.replace(/<c:scaling\b[^>]*>[\s\S]*?<\/c:scaling>/,
      scaling => {
        const minimum = '<c:min val="0"/>';
        const withoutMin = scaling.replace(/<c:min\b[^>]*\/>/g, "");
        if (withoutMin.includes("<c:extLst")) {
          return withoutMin.replace("<c:extLst", minimum + "<c:extLst");
        }
        return withoutMin.replace("</c:scaling>", minimum + "</c:scaling>");
      });

    const hidden = '<c:tickLblPos val="none"/>';
    if (/<c:tickLblPos\b/.test(axis)) {
      axis = axis.replace(/<c:tickLblPos\b[^>]*\/>/g, hidden);
    } else {
      const anchor = /<c:(?:spPr|txPr|crossAx)\b/;
      check(anchor.test(axis), "Cannot locate the value-axis label position");
      axis = axis.replace(anchor, match => hidden + match);
    }
    return axis;
  });

  check(axes > 0, "Bar chart is missing its value axis");

  result = result
    .replace(/<c:majorGridlines\b[^>]*\/>/g, "")
    .replace(/<c:majorGridlines\b[^>]*>[\s\S]*?<\/c:majorGridlines>/g, "")
    .replace(/<c:minorGridlines\b[^>]*\/>/g, "")
    .replace(/<c:minorGridlines\b[^>]*>[\s\S]*?<\/c:minorGridlines>/g, "");

  return result;
}

// Keep dark internal labels readable when a chart explicitly uses dark layer fills.
function backedChartLabelsXml(xml) {
  const background = '<c:spPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill>' +
    '<a:ln><a:noFill/></a:ln></c:spPr>';

  return xml.replace(/<c:dLbls\b[^>]*>[\s\S]*?<\/c:dLbls>/g, labels => {
    const leading = labels.match(/^<c:dLbls\b[^>]*>(?:\s*<c:dLbl>[\s\S]*?<\/c:dLbl>)*/);
    if (!leading) return labels;
    const prefix = leading[0];
    let rest = labels.slice(prefix.length);
    if (/<c:spPr\b/.test(rest)) {
      rest = rest.replace(/<c:spPr\b[^>]*>[\s\S]*?<\/c:spPr>/, background);
    } else {
      const anchor = /<c:(?:txPr|dLblPos|showLegendKey|showVal|showCatName|showSerName|showPercent)\b/;
      if (anchor.test(rest)) rest = rest.replace(anchor, match => background + match);
    }
    return prefix + rest;
  });
}

function editChartXml(xml, edit) {
  if (edit.zero) xml = zeroBarAxisXml(xml);
  if (edit.highlight) xml = highlightChartXml(xml, edit.highlight);
  if (edit.darkBackground) xml = backedChartLabelsXml(xml);
  return xml;
}

// Native drawing arrowheads support explicit width and length in DrawingML.
function flowArrowheadsXml(xml) {
  return xml.replace(/<a:tailEnd\b[^>]*\/>/g, tag => {
    if (!/\btype="triangle"/.test(tag)) return tag;
    const clean = tag.replace(/\s+(?:w|len)="[^"]*"/g, "");
    return clean.replace("/>", ' w="lg" len="lg"/>');
  });
}

function needsChartEdit(edit) {
  return Boolean(edit && (edit.zero || edit.highlight || edit.darkBackground));
}

// Only chart and flow parts requiring native XML overrides are rewritten.
function applyNativeEdits(file, chartEdits, flowSlides) {
  const chartChanges = chartEdits.filter(needsChartEdit).length;
  if (!chartChanges && !flowSlides.size) return;

  const zip = fs.readFileSync(file);
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  check(end >= 0, "Cannot locate the PowerPoint ZIP directory");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const chunks = [];
  const directory = [];
  const processedCharts = new Set();
  const processedFlows = new Set();
  let offset = 0;

  for (let i = 0; i < count; i++) {
    check(zip.readUInt32LE(at) === 0x02014b50, "Invalid PowerPoint ZIP entry");
    const nameLength = zip.readUInt16LE(at + 28);
    const entryLength = 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const entry = Buffer.from(zip.subarray(at, at + entryLength));
    const name = entry.toString("utf8", 46, 46 + nameLength);
    const local = entry.readUInt32LE(42);
    check(zip.readUInt32LE(local) === 0x04034b50, `Invalid ZIP header for ${name}`);
    const headerLength = 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const header = Buffer.from(zip.subarray(local, local + headerLength));
    const start = local + headerLength;
    let data = zip.subarray(start, start + entry.readUInt32LE(20));

    const chartMatch = /^ppt\/charts\/chart(\d+)\.xml$/.exec(name);
    const slideMatch = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
    const chartIndex = chartMatch ? Number(chartMatch[1]) - 1 : -1;
    const slideIndex = slideMatch ? Number(slideMatch[1]) : -1;
    const chartEdit = chartEdits[chartIndex];
    const editChart = needsChartEdit(chartEdit);
    const editFlow = flowSlides.has(slideIndex);

    if (editChart || editFlow) {
      const method = entry.readUInt16LE(10);
      check(method === 0 || method === 8, `Unsupported compression for ${name}`);
      const raw = method === 8 ? inflateRawSync(data) : data;
      let xml = raw.toString("utf8");
      if (editChart) {
        xml = editChartXml(xml, chartEdit);
        processedCharts.add(chartIndex);
      }
      if (editFlow) {
        xml = flowArrowheadsXml(xml);
        processedFlows.add(slideIndex);
      }
      data = Buffer.from(xml, "utf8");
      entry.writeUInt16LE(0, 10);
      entry.writeUInt32LE(crc32(data), 16);
      entry.writeUInt32LE(data.length, 20);
      entry.writeUInt32LE(data.length, 24);
    }

    entry.writeUInt16LE(entry.readUInt16LE(8) & ~8, 8);
    header.writeUInt16LE(entry.readUInt16LE(8), 6);
    header.writeUInt16LE(entry.readUInt16LE(10), 8);
    entry.copy(header, 14, 16, 28);
    entry.writeUInt32LE(offset, 42);
    chunks.push(header, data);
    directory.push(entry);
    offset += header.length + data.length;
    at += entryLength;
  }

  check(processedCharts.size === chartChanges,
    "Native chart numbering differs from the requested chart overrides");
  check(processedFlows.size === flowSlides.size,
    "PowerPoint slide numbering differs from the requested flow overrides");
  const footer = Buffer.from(zip.subarray(end));
  const central = Buffer.concat(directory);
  footer.writeUInt32LE(central.length, 12);
  footer.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...chunks, central, footer]));
}

function renderStats(c, s) {
  const { card, heading, text, P } = c;
  const n = s.stats.length;
  const gap = n === 5 ? 14.4 : n === 4 ? 16.6 : GAP;
  const w = (W - (n - 1) * gap) / n;
  const pad = n === 5 ? 13 : 17;
  const inner = w - 2 * pad;
  const area = contentBottom(s) - Y;
  const bigMax = n === 5 ? 38 : n === 4 ? 46 : 54;
  const bigH = Math.ceil(bigMax * 1.25) + 5;
  const labelIdeal = tallest(s.stats, item => item.label, inner,
    SIZE.statLabel[1], { bold: true, heading: true });
  const hasSub = s.stats.some(item => item.sub);
  const subIdeal = hasSub ? Math.max(...s.stats.map(item =>
    item.sub ? textHeight(item.sub, inner, SIZE.statSub[1]) : 0)) : 0;
  const labelH = Math.min(76, Math.max(30, labelIdeal));
  const h = Math.min(area, Math.max(180,
    2 * pad + bigH + 13 + labelH + (hasSub ? 10 + subIdeal : 0) + 5));
  const y = Y + (area - h) / 2;

  s.stats.forEach((item, i) => {
    const x = X + i * (w + gap);
    const style = toneStyle(item.tone, P);
    card(`Statistic ${i + 1}`, x, y, w, h, style.fill);
    heading(`Statistic ${i + 1} number`, item.big,
      x + pad, y + pad, inner, bigH,
      [28, bigMax], item.tone === "dark" ? P.amber : style.fg,
      { wrap: false });
    const ly = y + pad + bigH + 13;
    heading(`Statistic ${i + 1} meaning`, item.label,
      x + pad, ly, inner, labelH,
      SIZE.statLabel, style.fg, { valign: "top" });
    if (item.sub) {
      const sy = ly + labelH + 10;
      text(`Statistic ${i + 1} detail`, item.sub,
        x + pad, sy, inner, Math.max(16, y + h - pad - sy),
        SIZE.statSub, { color: style.sub, valign: "top" });
    }
  });
}

function renderCompare(c, s) {
  const { card, heading, bullets, text, P } = c;
  const w = (W - GAP) / 2;
  const bottom = contentBottom(s);
  const panelH = Math.min(282, bottom - Y - 75);
  const verdictY = Y + panelH + 15;

  [s.left, s.right].forEach((item, i) => {
    const x = X + i * (w + GAP);
    const style = toneStyle(item.tone ?? (i ? "highlight" : "default"), P);
    card(i ? "Right comparison" : "Left comparison", x, Y, w, panelH, style.fill);
    heading("Comparison heading", item.heading, x + 20, Y + 15, w - 40, 54,
      SIZE.comparisonHeading, style.fg);
    bullets("Comparison points", item.items, x + 20, Y + 78, w - 40, panelH - 95,
      SIZE.comparisonBody, style.body);
  });
  text("Verdict", s.verdict, X, verdictY, W, Math.min(60, bottom - verdictY),
    [18, 21], { bold: true, color: P.ink });
}

function shortenPath(value) {
  const original = plain(value);
  const parts = [];
  const pattern = /[^,;|\r\n]+|[,;|\r\n]+/g;
  let changed = false;
  for (const match of original.matchAll(pattern)) {
    const segment = match[0];
    const slash = Math.max(segment.lastIndexOf("/"), segment.lastIndexOf("\\"));
    const trimmed = segment.trim();
    if (slash < 0 || !trimmed || slash >= segment.trimEnd().length - 1) {
      parts.push(sliceText(value, match.index, match.index + segment.length));
      continue;
    }

    const leading = segment.length - segment.trimStart().length;
    const start = match.index + slash + 1;
    if (leading) parts.push(sliceText(value, match.index, match.index + leading));
    parts.push(sliceText(value, start, match.index + segment.length));
    changed = true;
  }
  if (!changed) return { value, original: null };

  if (typeof value === "string") {
    return { value: parts.join(""), original };
  }

  const runs = parts.flatMap(part => typeof part === "string"
    ? (part ? [{ text: part }] : []) : part);
  return { value: runs.length ? runs : "", original };
}

function isPathValue(value) {
  return /(?:^|[\\/])[^\\/\s]+\.[a-z0-9]{1,10}(?::\d+(?:-\d+)?|#L\d+)?$/i
    .test(plain(value).trim());
}

function tableColumnWidths(s, columns) {
  const names = columns.map(column => plain(column.label).toLowerCase());
  const title = plain(s.title).toLowerCase();
  const evidence = columns.length === 3 && columns[2].shortPath;
  const codeMap = columns.length === 2 && (
    /\bcode map\b|\brepository map\b|\bimplementation map\b/.test(title) ||
    columns.some(column => column.shortPath) ||
    names.some(name => /^(file|path|module|source file|file path|implementation)$/.test(name)) ||
    s.rows.some(row => row.some(isPathValue))
  );
  const defaults = columns.length === 3 && (
    /\bdefaults?\b/.test(title) || names.some(name => /\bdefault\b/.test(name))
  );

  let weights = s.widths;
  if (!weights) {
    if (evidence) weights = [12, 50, 38];
    else if (codeMap) weights = [35, 65];
    else if (defaults) weights = [33, 27, 40];
    else weights = columns.map(() => 1);
  }

  const total = weights.reduce((a, b) => a + b, 0);
  return weights.map(v => W * v / total);
}

function tableRowHeight(row, widths, size, header, boldFirst, selected, pad) {
  return Math.max(...row.map((value, j) => {
    const emphasized = Array.isArray(value) && value.some(run => run.bold);
    const bold = header || selected || (j === 0 && boldFirst) || emphasized;
    const width = widths[j] - 2 * TABLE.horizontalPad;
    check(width > 0, `Table column ${j + 1} is too narrow for its padding`);
    const model = estimate(value, width, size, { bold, heading: header });
    return Math.ceil(model.height + 2 * pad + 2);
  }));
}

// Give each row its measured height, then distribute the remaining space.
function distributeRowHeights(minimums, available) {
  const count = minimums.length;
  const minimumTotal = minimums.reduce((sum, n) => sum + n, 0);
  if (minimumTotal > available + 0.01) return null;

  const targetTotal = Math.min(available, Math.max(minimumTotal, count * 58));
  const result = [...minimums];
  let remaining = targetTotal - minimumTotal;
  const active = new Set(result.map((_, i) => i));

  while (remaining > 0.01 && active.size) {
    const totalActive = [...active].reduce((sum, i) => sum + result[i], 0);
    const target = (totalActive + remaining) / active.size;
    const fixed = [...active].filter(i => result[i] >= target - 0.001);
    if (!fixed.length) {
      for (const i of active) result[i] = target;
      remaining = 0;
    } else {
      for (const i of fixed) active.delete(i);
    }
  }

  return result;
}

function measureTablePage(s, columns, widths, entries) {
  const available = contentBottom(s) - Y;
  const firstColBold = s.firstColBold ?? (columns.length <= 3);
  const headerSize = SIZE.tableHeader[0];
  const header = columns.map(column => column.label);

  // Prefer 14 pt data throughout. Only use 13 pt if the larger type cannot fit.
  for (const bodySize of [SIZE.tableCell[0], SIZE.tableDenseCell[0]]) {
    const dense = bodySize === SIZE.tableDenseCell[0];
    const pad = dense ? TABLE.densePad : TABLE.regularPad;
    const averageHeight = available / (entries.length + 1);
    const minimum = dense ? 25 : Math.min(TABLE.preferredRowHeight,
      Math.max(29, averageHeight));

    const heights = [
      Math.max(30, minimum,
        tableRowHeight(header, widths, headerSize, true, false, false, pad)),
      ...entries.map(entry => Math.max(minimum,
        tableRowHeight(entry.cells, widths, bodySize, false, firstColBold,
          entry.index === s.highlightRow, pad))),
    ];

    const rowHeights = distributeRowHeights(heights, available);
    if (!rowHeights) continue;

    return {
      widths, rowHeights, headerSize, bodySize, pad, firstColBold,
    };
  }

  return null;
}

function prepareTableSlides(s) {
  const columns = s.columns.map(columnSpec);
  const widths = tableColumnWidths(s, columns);
  const entries = s.rows.map((row, index) => {
    const paths = [];
    const cells = row.map((value, j) => {
      if (!columns[j].shortPath) return value;
      const shortened = shortenPath(value);
      if (shortened.original) paths.push(shortened.original);
      return shortened.value;
    });
    return { cells, index, paths };
  });

  const pages = [];
  let start = 0;
  while (start < entries.length) {
    const remaining = entries.length - start;
    const maxRows = Math.min(TABLE.maxRows, remaining);
    let chosen;
    let layout;

    for (let size = maxRows; size >= 1; size--) {
      const candidate = entries.slice(start, start + size);
      const measured = measureTablePage(s, columns, widths, candidate);
      if (measured) {
        chosen = candidate;
        layout = measured;
        break;
      }
    }

    check(chosen, `Table row ${start + 1} cannot fit on a slide at the minimum font size`);

    if (remaining - chosen.length === 1 && chosen.length >= 4) {
      const balanced = entries.slice(start, start + Math.ceil(remaining / 2));
      const measured = measureTablePage(s, columns, widths, balanced);
      if (measured) {
        chosen = balanced;
        layout = measured;
      }
    }

    const fullPaths = [...new Set(chosen.flatMap(entry => entry.paths))];
    const originalNotes = plain(s.notes);
    const additionalPaths = fullPaths.filter(value => !originalNotes.includes(value));
    const notes = additionalPaths.length
      ? `${originalNotes}\n\nFull source locations\n${additionalPaths.join("\n")}`
      : originalNotes;

    const localHighlight = chosen.findIndex(entry => entry.index === s.highlightRow);
    pages.push({
      ...s,
      columns: columns.map(column => column.label),
      rows: chosen.map(entry => entry.cells),
      highlightRow: localHighlight >= 0 ? localHighlight : undefined,
      notes,
      tableLayout: layout,
    });
    start += chosen.length;
  }

  if (pages.length > 1) {
    pages.forEach((page, i) => {
      page.notes = `Table part ${i + 1} of ${pages.length}.\n\n${page.notes}`;
      if (i > 0) page.extras = [];
    });
  }
  return pages;
}

function tableRuns(value, P, size, bold, header) {
  const parts = typeof value === "string"
    ? [{ text: value, options: {} }]
    : rich(value, P, size, !header);
  return parts.map(part => ({
    text: part.text,
    options: {
      ...part.options,
      fontSize: size,
      fontFace: header ? "+mj-lt" : "+mn-lt",
      bold: bold || part.options.bold === true,
      color: part.options.color ?? (header ? P.white : P.ink),
      paraSpaceBefore: 0,
      paraSpaceAfter: 0,
    },
  }));
}

function renderTable(c, s) {
  const { slide, P, warn, objectName } = c;
  const { widths, rowHeights, headerSize, bodySize, pad, firstColBold } = s.tableLayout;
  const horizontalPad = TABLE.horizontalPad;

  const data = [s.columns, ...s.rows].map((row, r) => row.map((value, j) => {
    const header = r === 0;
    const selected = !header && r - 1 === s.highlightRow;
    const keyColumn = !header && j === 0 && firstColBold;
    const bold = header || selected || keyColumn;
    const fill = header ? P.ink : selected ? P.highlight : r % 2 ? P.card : P.white;
    const hasBoldRun = Array.isArray(value) && value.some(run => run.bold);
    const size = header ? headerSize : bodySize;
    const pathCell = !header && isPathValue(value);

    fitText(warn, `Table row ${r}, column ${j + 1}`, value,
      widths[j] - 2 * horizontalPad, rowHeights[r] - 2 * pad,
      size, { bold: bold || hasBoldRun, heading: header, wrap: !pathCell });

    return {
      text: tableRuns(value, P, size, bold, header),
      options: {
        fill: { color: fill },
        color: header ? P.white : P.ink,
        bold,
        fontSize: size,
        fontFace: header ? "+mj-lt" : "+mn-lt",
        margin: [pad, horizontalPad, pad, horizontalPad],
        align: "left",
        valign: "middle",
        paraSpaceBefore: 0,
        paraSpaceAfter: 0,
        border: { type: "none", color: fill, pt: 0 },
      },
    };
  }));

  const height = rowHeights.reduce((sum, value) => sum + value, 0);
  slide.addTable(data, {
    ...box(X, Y, W, height),
    colW: widths.map(inch),
    rowH: rowHeights.map(inch),
    autoPage: false,
    margin: 0,
    fontSize: bodySize,
    fontFace: "+mn-lt",
    color: P.ink,
    objectName: objectName("Data table"),
    paraSpaceAfter: 0,
    paraSpaceBefore: 0,
    border: { type: "none", color: P.white, pt: 0 },
  });
}

function renderTimeline(c, s) {
  const { card, dot, heading, text, line, bullets, P } = c;
  const n = s.phases.length;
  const gap = n === 5 ? 14.4 : GAP;
  const w = (W - gap * (n - 1)) / n;
  const cardX = i => X + i * (w + gap);
  const center = i => cardX(i) + w / 2;
  const diameter = 42;
  const centerY = 139;
  const cardY = 186;
  const cardH = Math.min(270, contentBottom(s) - cardY);

  // Draw the connector first so the circles hide the line beneath their digits.
  line("Milestone sequence",
    { x: center(0), y: centerY },
    { x: center(n - 1), y: centerY },
    false, true, P.grey, 2);

  s.phases.forEach((phase, i) => {
    const x = cardX(i);
    const style = toneStyle(phase.tone, P);
    const pad = n >= 4 ? 12 : 17;

    dot("Milestone", i + 1,
      center(i) - diameter / 2, centerY - diameter / 2, diameter);
    card("Phase", x, cardY, w, cardH, style.fill);
    text("Phase timing", phase.when, x + pad, cardY + 15, w - 2 * pad, 32,
      [14, 16], { color: style.sub, bold: true });
    heading("Phase name", phase.label, x + pad, cardY + 51, w - 2 * pad, 51,
      SIZE.cardHeading, style.fg, { valign: "top" });
    bullets("Phase milestones", phase.items, x + pad, cardY + 109, w - 2 * pad,
      cardH - 125, [14, 17], style.body);
  });
}

function renderChips(c, s) {
  const { card, heading, text, P } = c;
  const bottom = contentBottom(s);
  const calloutH = 86;
  const calloutY = bottom - calloutH;
  const statusArea = calloutY - Y - 10;
  const pitch = Math.min(81, statusArea / s.chips.length);
  const h = Math.min(50.4, pitch - 8);
  const top = Y + (statusArea - pitch * s.chips.length) / 2;
  s.chips.forEach((chip, i) => {
    const y = top + i * pitch + (pitch - h) / 2;
    const style = toneStyle(chip.tone, P);
    card("Status chip", X, y, 145, h, style.fill);
    heading("Status", chip.label, X + 12, y, 121, h, SIZE.chipLabel, style.fg);
    text("Meaning", chip.text, X + 169, y - 2, W - 169, h + 4, SIZE.chipBody);
  });
  card("Decision rule", X, calloutY, W, calloutH, P.highlight);
  heading("Rule heading", s.callout.heading, X + 17, calloutY + 8, 231, 68,
    SIZE.cardHeading);
  text("Rule explanation", s.callout.body, X + 262, calloutY + 8, W - 280, 68,
    SIZE.body);
}

function renderCode(c, s) {
  const { card, heading, text, bullets, P } = c;
  const h = Math.min(350, contentBottom(s) - Y);
  card("Code example", X, Y, 546, h, P.ink);
  heading("Language", s.lang, X + 19, Y + 13, 508, 29, 15, P.amber);
  text("Source code", s.code, X + 19, Y + 57, 508, h - 78, [12, 13],
    { color: P.white, mono: true, valign: "top", wrap: false });
  heading("Reading guide", "What to notice", 614, Y + 3, 300, 45, 20);
  bullets("Explanation", s.explain, 614, Y + 65, 300, h - 71, SIZE.body);
}

function renderQuote(c, s) {
  const { card, heading, text, P } = c;
  const y = Y + Math.min(24, (contentBottom(s) - Y - 288) / 2);
  card("Quotation", X, y, W, 288, P.card);
  heading("Opening quote", "\u201C", X + 20, y + 13, 72, 100, 83, P.gold);
  text("Quotation text", s.quote, X + 95, y + 29, W - 132, 162,
    [24, 28], { italic: true });
  text("Attribution", s.by, X + 95, y + 211, W - 132, 50,
    [16, 18], { bold: true, color: P.muted });
}

function renderMatrix(c, s) {
  const { card, text, heading, line, shape, S, P, warn } = c;
  const plot = rect(X + 108, Y + 4, W - 112,
    Math.min(312, contentBottom(s) - Y - 48));
  const gap = 8;
  const qw = (plot.w - gap) / 2;
  const qh = (plot.h - gap) / 2;
  const names = ["Quick wins", "Major projects", "Fill-ins", "Defer"];
  const quadrants = [];
  for (let i = 0; i < 4; i++) {
    const x = plot.x + (i % 2) * (qw + gap);
    const y = plot.y + Math.floor(i / 2) * (qh + gap);
    const r = rect(x, y, qw, qh);
    quadrants.push(r);
    card(names[i], x, y, qw, qh, i === 0 ? P.highlight : P.card);
    heading("Quadrant", names[i], x + 11, y + 5, qw - 22, 23, 14, P.muted);
  }
  line("Increasing impact", { x: X + 94, y: plot.b }, { x: X + 94, y: plot.y },
    true, false, P.muted);
  text("Vertical axis", s.yLabel, X, plot.y + (plot.h - 115) / 2, 83, 115, [14, 16],
    { bold: true });
  line("Increasing effort", { x: plot.x, y: plot.b + 12 },
    { x: plot.r, y: plot.b + 12 }, true, false, P.muted);
  text("Horizontal axis", s.xLabel, plot.x, plot.b + 17, plot.w, 27,
    [14, 16], { bold: true, align: "right" });

  const occupied = [];
  const placements = [];
  for (const [i, item] of s.items.entries()) {
    const qi = (item.x >= 0.5 ? 1 : 0) + (item.y >= 0.5 ? 0 : 2);
    const q = quadrants[qi];
    const px = plot.x + item.x * plot.w;
    const py = plot.b - item.y * plot.h;
    const w = Math.min(q.w - 24,
      Math.max(84, characterUnits(plain(item.label)) * 7.5 + 24));
    const h = 31;
    const style = toneStyle(item.tone ?? "dark", P);
    let best;
    const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
    const tryPosition = (x, y) => {
      const r = rect(clamp(x, q.x + 7, q.r - w - 7),
        clamp(y, q.y + 31, q.b - h - 6), w, h);
      if (occupied.some(other => intersects(r, other, 4))) return;
      const cost = Math.hypot(r.x + r.w / 2 - px, r.y + r.h / 2 - py);
      if (!best || cost < best.cost) best = { r, cost };
    };
    tryPosition(px - w / 2, py - h / 2);
    for (let y = q.y + 31; y <= q.b - h; y += 35) {
      for (let x = q.x + 7; x < q.r; x += 14) tryPosition(x, y);
    }
    check(best, `Matrix item ${i + 1} has no space. Shorten labels or split the slide`);
    if (best.cost > 75) warn(`Matrix label "${plain(item.label)}" moved to avoid a collision`);
    occupied.push(best.r);
    placements.push({ item, style, px, py, ...best });
  }
  for (const { r, px, py, cost } of placements) {
    if (cost > 20) {
      line("Matrix label leader", { x: px, y: py },
        { x: r.x + r.w / 2, y: r.y + r.h / 2 }, false, false, P.muted, 0.8);
      shape(S.ellipse, "Matrix position", px - 3, py - 3, 6, 6, P.ink);
    }
  }
  for (const { item, style, r } of placements) {
    card("Matrix item", r.x, r.y, r.w, r.h, style.fill,
      { line: { color: style.dark ? style.fill : P.grey, width: 0.7 } });
    text("Matrix label", item.label, r.x + 9, r.y, r.w - 18, r.h,
      SIZE.matrixLabel, { color: style.fg, bold: true });
  }
}

function renderClosing(c, s) {
  const { placeholder, card, dot, text, P } = c;
  placeholder("headline", s.headline);
  const linkY = contentBottom(s) - 54;
  const pitch = Math.min(65, (linkY - 194 - 14) / s.points.length);
  s.points.forEach((point, i) => {
    const y = 194 + i * pitch;
    const d = Math.min(36, pitch - 5);
    dot("Action", i + 1, X, y + 3, d);
    text("Next action", point, X + 54, y, W - 54, pitch - 3,
      [16, 19], { color: P.white });
  });
  const w = (W - GAP * (s.links.length - 1)) / s.links.length;
  s.links.forEach((link, i) => {
    const x = X + i * (w + GAP);
    const target = plain(link).trim();
    card("Resource", x, linkY, w, 54, P.night);
    text("Resource link", link, x + 13, linkY + 3, w - 26, 48, [14, 16], {
      color: P.amber, bold: true,
      ...(/^(https?:\/\/|mailto:)/i.test(target) ? { hyperlink: { url: target } } : {}),
    });
  });
}

function imageHeader(data, name) {
  if (data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") {
    check(data.length >= 33 && data.readUInt32BE(8) === 13 &&
      data.toString("latin1", 12, 16) === "IHDR", `Invalid PNG header in "${name}"`);
    return {
      type: "png", width: data.readUInt32BE(16), height: data.readUInt32BE(20),
    };
  }

  check(data[0] === 0xff && data[1] === 0xd8, `Image "${name}" must be PNG or JPEG`);
  let at = 2;
  while (at < data.length && data[at] === 0xff) {
    while (data[at] === 0xff) at++;
    const marker = data[at++];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (at + 2 > data.length) break;
    const length = data.readUInt16BE(at);
    if (length < 2 || at + length > data.length) break;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      check(length >= 8, `Invalid JPEG frame header in "${name}"`);
      return {
        type: "jpeg", width: data.readUInt16BE(at + 5), height: data.readUInt16BE(at + 3),
      };
    }
    at += length;
  }
  throw new Error(`Cannot read JPEG frame dimensions from "${name}"`);
}

function renderImage(c, s) {
  const { slide, shape, bullets, objectName, S, P } = c;
  const data = fs.readFileSync(path.resolve(__dirname, "..", s.image));
  const { type, width, height } = imageHeader(data, s.image);
  check(width > 0 && height > 0, `Image "${s.image}" needs positive dimensions`);

  const areaW = s.side?.length ? 561.6 : W;
  const areaH = contentBottom(s) - Y;
  const scale = Math.min(areaW / width, areaH / height);
  const w = width * scale;
  const h = height * scale;
  const x = X + (areaW - w) / 2;
  const y = Y + (areaH - h) / 2;
  shape(S.rect, "Picture border", x, y, w, h, P.white, {
    line: { color: P.grey, width: 1 },
  });
  slide.addImage({
    ...box(x, y, w, h), objectName: objectName("Picture"), altText: s.alt,
    data: `image/${type};base64,${data.toString("base64")}`,
  });
  if (s.side?.length) {
    bullets("Picture details", s.side, X + areaW + GAP, Y, W - areaW - GAP, areaH);
  }
}

async function render(c, s, chartEdits) {
  c.placeholder("title", s.title);
  switch (s.type) {
    case "title":
      for (const key of ["subtitle", "byline", "date"]) c.placeholder(key, s[key]);
      if (s.visual === "layers") plates(c);
      else c.dot("Opening marker", "1", 713, 207, 104);
      break;
    case "section":
      c.placeholder("kicker", s.kicker);
      c.placeholder("subtitle", s.subtitle);
      plates(c, true);
      break;
    case "agenda": renderAgenda(c, s); break;
    case "statement": renderStatement(c, s); break;
    case "cards": await renderCards(c, s); break;
    case "steps": renderSteps(c, s); break;
    case "flow": renderFlow(c, s); break;
    case "chart": renderChart(c, s, chartEdits); break;
    case "stats": renderStats(c, s); break;
    case "compare": renderCompare(c, s); break;
    case "table": renderTable(c, s); break;
    case "timeline": renderTimeline(c, s); break;
    case "chips": renderChips(c, s); break;
    case "code": renderCode(c, s); break;
    case "quote": renderQuote(c, s); break;
    case "matrix": renderMatrix(c, s); break;
    case "closing": renderClosing(c, s); break;
    case "image": renderImage(c, s); break;
    default: throw new Error(`Unknown slide type "${s.type}"`);
  }
  annotations(c, s);
  c.slide.addNotes(plain(s.notes).replace(/\r\n/g, "\n"));
}

async function buildDeck(seed, outFile) {
  fields(seed, "title footer", "seed.");
  list(seed.sections, "seed.sections");
  check(typeof outFile === "string" && /\.pptx$/i.test(outFile),
    "outFile must be a .pptx path");

  const pres = new PptxGenJS();
  pres.layout = "LAYOUT_WIDE";
  pres.title = plain(seed.title);
  pres.author = "Prashansa Tuladhar";
  pres.company = "Pustak";
  pres.theme = {
    headFontFace: THEME.headFontFace,
    bodyFontFace: THEME.bodyFontFace,
  };

  const P = palette(pres);
  const warnings = [];
  const chartEdits = [];
  const flowSlides = new Set();
  let count = 0;
  const report = message => {
    warnings.push(message);
    console.warn(message);
  };
  fitText(report, "Deck footer", seed.footer, 810, 18, 11);
  const layouts = defineLayouts(pres, P, seed.footer);
  const sectionNames = new Set();

  for (const [sectionIndex, section] of seed.sections.entries()) {
    fields(section, "title", `sections[${sectionIndex}].`);
    const sectionTitle = plain(section.title);
    check(!sectionNames.has(sectionTitle), `Duplicate section title "${sectionTitle}"`);
    sectionNames.add(sectionTitle);
    list(section.slides, `Section "${sectionTitle}" slides`);
    pres.addSection({ title: sectionTitle });

    for (const original of section.slides) {
      const firstNumber = count + 1;
      try {
        validateSlide(original);
        const slides = original.type === "table"
          ? prepareTableSlides(original) : [original];

        if (slides.length > 1) {
          console.log(`${path.basename(outFile)} slide ${firstNumber}: ` +
            `table split into ${slides.length} slides to preserve readable text`);
        }

        for (const s of slides) {
          count++;
          const prefix = `${path.basename(outFile)} slide ${count}`;
          const warn = message => report(`${prefix}: ${message}`);
          if (/\.\s*$/.test(plain(s.title))) warn("Remove the period at the end of the title");
          const masterName = s.type === "title" ? "TITLE_DARK" :
            s.type === "section" ? "SECTION_DARK" :
            s.type === "closing" ? "CONTENT_DARK" :
            (s.appendix ?? section.appendix) ? "APPENDIX" : "CONTENT";
          const slide = pres.addSlide({ masterName, sectionTitle });
          const c = canvas(pres, slide, P, layouts.get(masterName), warn);
          if (s.type === "flow") flowSlides.add(count);
          await render(c, s, chartEdits);
        }
      } catch (error) {
        const number = Math.max(firstNumber, count);
        throw new Error(`${path.basename(outFile)} slide ${number} in ` +
          `"${sectionTitle}": ${error.message}`, { cause: error });
      }
    }
  }

  const file = path.resolve(outFile);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await pres.writeFile({ fileName: file, compression: false });
  applyNativeEdits(file, chartEdits, flowSlides);
  await applyTheme(file, THEME);
  return { file, slideCount: count, warnings };
}

module.exports = { buildDeck };
