export type Version = "open" | "goodreads";
export type Shelf = "read" | "to_read" | "current" | "dnf";
export type ReadingShelf = Exclude<Shelf, "dnf">;

export interface ProfileBook {
  id: number;
  rating: number;
  shelf: Shelf;
  date?: string;
  source: "import" | "pick" | "thumb";
  // An explicit choice survives another import. Null removes the work from My shelves.
  shelfEdit?: ReadingShelf | null;
  ratingEdited?: boolean;
  title?: string;
  authors?: string;
  year?: number | null;
  coverId?: number | null;
  isbn?: string;
  isbn13?: string;
}

export interface Profile {
  books: ProfileBook[];
  updated: string;
}

export interface Settings {
  gems: number;
  varied: number;
  version: Version | null;
  noExternal: boolean;
  theme: "system" | "light" | "dark";
}

export interface Reason {
  book: number;
  kind: "cf" | "text";
  amount: number;
}

export interface Pick {
  id: number;
  score: number;
  reasons: Reason[];
}

export interface CatalogueRow {
  displayTitle?: string | null;
  id: number;
  work: string;
  title: string;
  authors: string;
  year: number | null;
  coverId: number | null;
  lang: string | null;
  subjects: string[];
  wikipedia: string | null;
  isbn?: string;
  isbn13?: string;
}

export interface FusionParams {
  cf?: string;
  dim: number;
  k_neigh: number;
  w_cf: number;
  w_txt: number;
  w_pop: number;
  w_gems?: number;
  weights?: "rating" | "binary";
  min_weight?: number;
  prior_prec?: number;
  noise?: number;
}

export interface FileRecord {
  path: string;
  bytes: number;
  sha256: string;
  start?: number;
  rows?: number;
  bucket?: number;
  first?: string;
  last?: string;
}

export interface ReaderRecord extends FileRecord {
  title: string;
  words: number;
}

export interface ReaderManifest {
  schema: 1;
  books: Record<string, ReaderRecord>;
  runs: string[];
}

export interface ReaderRun {
  s: string;
  i?: true;
  b?: true;
  sc?: true;
}

export type ReaderBlock =
  | { t: "h2" | "h3" | "p" | "quote"; runs: ReaderRun[] }
  | { t: "verse"; runs: ReaderRun[][] }
  | { t: "hr"; runs: [] };

export interface StandardEbooksSource {
  name: "Standard Ebooks";
  url: string;
  repo: string;
  commit: string;
  license: string;
}

export interface GutenbergSource {
  name: "Project Gutenberg";
  ebook: number;
  url: string;
  license: string;
}

export interface ReaderBook {
  schema: 1;
  work: string;
  title: string;
  authors: string[];
  language: string;
  source: StandardEbooksSource | GutenbergSource;
  chapters: { id: string; title: string; blocks: ReaderBlock[] }[];
  end: { colophon: ReaderBlock[]; uncopyright: ReaderBlock[] };
}

export interface ModelVersion {
  default: boolean;
  dim: number;
  params: FusionParams;
  pop_max: number;
  files: Record<string, FileRecord[]>;
  runs: string[];
  card: string;
}

/** The shared mood search space. Both versions use it. */
export interface MoodSpace {
  /** Width of the stored rows: the PCA width, or the encoder width without PCA. */
  dim: number;
  /** Number of PCA components. Zero means no projection. */
  pca_dims: number;
  variant: string;
  /** Ids of the evaluation runs of the shipped encoder. */
  runs: string[];
  quantization?: string;
  /** Groups `query` (encoder files), `moodpca` (optional), `moodvec` and `moodscale`. */
  files: Record<string, FileRecord[]>;
}

export interface Manifest {
  schema: 1;
  built: string;
  catalogue: { n: number; files: FileRecord[] };
  versions: Partial<Record<Version, ModelVersion>>;
  /** Absent in older releases. Then each version has its own `query` group. */
  mood?: MoodSpace;
  reader?: ReaderManifest;
  previous?: FileRecord[];
}

export interface PickSettings {
  gems: number;
  varied: number;
  k: number;
}

export type ScorerInput =
  | { type: "init"; version: Version | null }
  | { type: "recommend"; profile: ProfileBook[]; settings: PickSettings }
  | { type: "similar"; id: number; kind: "cf" | "text"; k: number }
  | { type: "feedback"; id: number; reward: 0 | 1 }
  | { type: "vibe"; vector: Float32Array; k: number };

export type ScorerOutput =
  | { type: "picks"; pass: 1 | 2; picks: Pick[]; thin: boolean }
  | { type: "similar"; id: number; kind: "cf" | "text"; picks: Pick[] }
  | { type: "progress"; what: string; bytes: number; total: number }
  | { type: "error"; what: string; retry: boolean };
