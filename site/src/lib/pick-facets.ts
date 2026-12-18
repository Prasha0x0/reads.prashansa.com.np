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

export function readFilters(input: unknown): Filters {
  const result = emptyFilters();
  if (!input || typeof input !== 'object') return result;
  for (const key of facets) {
    const values = (input as Partial<Filters>)[key];
    if (!Array.isArray(values)) continue;
    result[key] = [...new Set(values.filter((v): v is string =>
      typeof v === 'string' && Boolean(v) &&
      (key !== 'year' || years.some(year => year === v))))];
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

const names: Record<string, string> = {
  eng: 'English', en: 'English', fre: 'French', fra: 'French', ger: 'German',
  deu: 'German', spa: 'Spanish', hin: 'Hindi', nep: 'Nepali', ben: 'Bengali',
  chi: 'Chinese', zho: 'Chinese', jpn: 'Japanese', rus: 'Russian', ita: 'Italian',
  por: 'Portuguese', und: 'Undetermined', mul: 'Multiple languages',
};
const display = new Intl.DisplayNames(['en'], { type: 'language' });

export function languageName(code: string) {
  if (Object.hasOwn(names, code)) return names[code];
  try { return display.of(code) ?? code; } catch { return code; }
}

export function facetOptions(rows: FacetRow[], excluded: Set<number>): Filters {
  const languages = new Set<string>();
  const genres = new Map<string, number>();
  for (const row of rows) {
    for (const code of row.languages) languages.add(code);
    if (row.genre && !excluded.has(row.id)) genres.set(row.genre, (genres.get(row.genre) ?? 0) + 1);
  }
  return {
    language: [...languages].sort((a, b) => {
      const left = languageName(a), right = languageName(b);
      return Number(right === 'English') - Number(left === 'English') ||
        left.localeCompare(right, 'en') || a.localeCompare(b, 'en');
    }),
    year: [...years],
    genre: [...genres].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'en'))
      .slice(0, 12).map(([name]) => name),
  };
}

export function candidateMask(n: number, rows: FacetRow[], filters: Filters) {
  if (!hasFilters(filters)) return undefined;
  const language = new Set(filters.language);
  const year = new Set(filters.year);
  const genre = new Set(filters.genre);
  const mask = new Uint8Array(n);
  for (const row of rows) {
    if ((!language.size || row.languages.some(code => language.has(code))) &&
        (!year.size || year.has(row.year)) && (!genre.size || genre.has(row.genre))) {
      mask[row.id] = 1;
    }
  }
  return mask;
}
