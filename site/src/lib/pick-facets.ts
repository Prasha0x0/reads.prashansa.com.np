import { displaySubjects } from './book-display.ts';

export const years = ['Before 1900', '1900 to 1999', '2000 and later'] as const;
export const facets = ['language', 'year', 'genre'] as const;
export type Facet = typeof facets[number];
export type Filters = Record<Facet, string[]>;

export interface FacetRow {
  id: number;
  languages: string[];
  year: string;
  genre: string;
}

export function emptyFilters(): Filters {
  return { language: [], year: [], genre: [] };
}

export function hasFilters(filters: Filters) {
  return facets.some(key => filters[key].length > 0);
}

// Catalogue codes whose names or aliases vary across browser language data.
const names: Record<string, string> = {
  ae: 'Avestan', ave: 'Avestan', afa: 'Afro-Asiatic languages', akk: 'Akkadian',
  alt: 'Southern Altai', ang: 'Old English', arc: 'Official Aramaic',
  arn: 'Mapudungun', art: 'Artificial languages', awa: 'Awadhi',
  ba: 'Bashkir', bak: 'Bashkir', bal: 'Baluchi', ban: 'Balinese',
  bo: 'Tibetan', tib: 'Tibetan', bod: 'Tibetan', bra: 'Braj',
  cel: 'Celtic languages', cmc: 'Chamic languages', cpf: 'French-based creoles and pidgins',
  cu: 'Church Slavic', chu: 'Church Slavic', del: 'Delaware', egy: 'Ancient Egyptian',
  enm: 'Middle English', inc: 'Indo-Aryan languages', new: 'Newari',
  ota: 'Ottoman Turkish', sit: 'Sino-Tibetan languages', srx: 'Sirmauri',
  chi: 'Chinese', zho: 'Chinese', zh: 'Chinese', fil: 'Filipino', tgl: 'Filipino', tl: 'Filipino',
  en: 'English', eng: 'English', fre: 'French', fra: 'French', ger: 'German', deu: 'German',
  und: 'Undetermined', mul: 'Multiple languages',
};
const display = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const catalogueNames = new Map<string, string>();

export function languageName(code: string): string {
  const cached = catalogueNames.get(code);
  if (cached !== undefined) return cached;
  let name = code;
  if (Object.hasOwn(names, code)) name = names[code];
  else {
    try { name = display.of(code) ?? code; } catch { /* Keep an unrecognised code visible. */ }
  }
  catalogueNames.set(code, name);
  return name;
}

export function facetKey(key: Facet, value: string): string {
  return key === 'language' ? languageName(value) : key === 'genre' ? value.toLowerCase() : value;
}

export function readFilters(input: unknown): Filters {
  const result = emptyFilters();
  if (!input || typeof input !== 'object') return result;
  for (const key of facets) {
    const values = (input as Partial<Filters>)[key];
    if (!Array.isArray(values)) continue;
    const seen = new Set<string>();
    for (const value of values) {
      if (typeof value !== 'string' || !value || (key === 'year' && !years.some(y => y === value))) continue;
      const identity = facetKey(key, value);
      if (!seen.has(identity)) result[key].push(value);
      seen.add(identity);
    }
  }
  return result;
}

export function facetRow(id: number, lang: unknown, year: unknown, subjects: unknown): FacetRow {
  const languages = (Array.isArray(lang) ? lang : [lang])
    .filter((value): value is string => typeof value === 'string')
    .flatMap(value => value.toLowerCase().replace(/\/languages\//g, '').split(/[\s,;|/]+/))
    .filter(code => /^[a-z]{2,3}(?:-[a-z0-9]+)*$/.test(code));
  const labels = Array.isArray(subjects)
    ? subjects.filter((value): value is string => typeof value === 'string') : [];
  return {
    id,
    languages: [...new Set(languages)],
    year: typeof year === 'number' && Number.isInteger(year) && year > 0
      ? years[year < 1900 ? 0 : year < 2000 ? 1 : 2] : '',
    genre: displaySubjects(labels).tag ?? '',
  };
}

export function facetOptions(rows: FacetRow[], excluded: Set<number>): Filters {
  const languages = new Map<string, string>();
  const genres = new Map<string, { name: string; count: number }>();
  for (const row of rows) {
    for (const code of row.languages) {
      const name = languageName(code);
      if (!languages.has(name)) languages.set(name, code);
    }
    if (!row.genre || excluded.has(row.id)) continue;
    const key = facetKey('genre', row.genre);
    const genre = genres.get(key);
    if (genre) genre.count++;
    else genres.set(key, { name: row.genre, count: 1 });
  }
  return {
    language: [...languages].sort(([a], [b]) =>
      Number(b === 'English') - Number(a === 'English') || a.localeCompare(b, 'en')
    ).map(([, code]) => code),
    year: [...years],
    genre: [...genres.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'en'))
      .slice(0, 12).map(genre => genre.name),
  };
}

export function candidateMask(n: number, rows: FacetRow[], filters: Filters) {
  if (!hasFilters(filters)) return undefined;
  const language = new Set(filters.language.map(languageName));
  const year = new Set(filters.year);
  const genre = new Set(filters.genre.map(value => facetKey('genre', value)));
  const mask = new Uint8Array(n);
  for (const row of rows) {
    if ((!language.size || row.languages.some(code => language.has(languageName(code)))) &&
        (!year.size || year.has(row.year)) && (!genre.size || genre.has(facetKey('genre', row.genre)))) {
      mask[row.id] = 1;
    }
  }
  return mask;
}
