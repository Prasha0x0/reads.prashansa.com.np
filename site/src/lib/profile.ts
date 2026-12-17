import type { Profile, ProfileBook, Settings } from './types.ts';

export const defaultSettings: Readonly<Settings> = Object.freeze({
  gems: 0, varied: 0, version: null, noExternal: false, theme: 'system',
});

export function emptyProfile(): Profile {
  return { books: [], updated: '' };
}

export let storageMode: 'indexeddb' | 'memory' = 'indexeddb';
const db = import('idb-keyval').then(api => ({
  api, store: api.createStore('pustak', 'reader'),
}));
const memory = new Map<string, unknown>();
let tail = Promise.resolve();

function ordered<T>(operation: () => Promise<T>): Promise<T> {
  const result = tail.then(operation);
  tail = result.then(() => {}, () => {});
  return result;
}

async function read<T>(key: string, fallback: T): Promise<T> {
  if (storageMode === 'indexeddb') {
    try {
      const { api, store } = await db;
      const value = await api.get<T>(key, store);
      memory.set(key, value ?? fallback);
    } catch {
      storageMode = 'memory';
    }
  }
  return structuredClone((memory.get(key) ?? fallback) as T);
}

async function write(entries: [string, unknown][]) {
  if (storageMode === 'indexeddb') {
    try {
      const { api, store } = await db;
      await api.setMany(entries, store);
    } catch {
      storageMode = 'memory';
    }
  }
  for (const [key, value] of entries) memory.set(key, structuredClone(value));
}

function cleanBook(book: ProfileBook): ProfileBook {
  if (!book || !Number.isSafeInteger(book.id) || book.id < 0 ||
      !Number.isInteger(book.rating) || book.rating < 0 || book.rating > 5 ||
      !['read', 'to_read', 'current', 'dnf'].includes(book.shelf) ||
      !['import', 'pick', 'thumb'].includes(book.source) ||
      (book.date != null && typeof book.date !== 'string')) {
    throw new Error('A book has an invalid id, shelf or rating.');
  }
  const { id, rating, shelf, source } = book;
  return { id, rating, shelf, source, ...(book.date ? { date: book.date } : {}) };
}

export function mergeBooks(profile: Profile, additions: ProfileBook[]): Profile {
  const books = new Map(profile.books.map(book => [book.id, book]));
  for (const book of additions) books.set(book.id, cleanBook(book));
  return { books: [...books.values()], updated: new Date().toISOString() };
}

export function thumbBook(id: number, reward: 0 | 1): ProfileBook {
  return { id, rating: reward ? 5 : 1, shelf: 'read', source: 'thumb' };
}

function cleanSettings(value: Partial<Settings>): Settings {
  const s = { ...defaultSettings, ...value };
  if (![s.gems, s.varied].every(n => Number.isFinite(n) && n >= 0 && n <= 1) ||
      ![null, 'open', 'goodreads'].includes(s.version) ||
      typeof s.noExternal !== 'boolean' || !['system', 'light', 'dark'].includes(s.theme)) {
    throw new Error('Invalid reader settings.');
  }
  const { gems, varied, version, noExternal, theme } = s;
  return { gems, varied, version, noExternal, theme };
}

export const loadProfile = () => ordered(() => read('profile', emptyProfile()));
export const loadSettings = () => ordered(() => read<Settings>('settings', { ...defaultSettings }));
export const saveProfile = (value: Profile) => ordered(() => write([['profile', value]]));
export const saveSettings = (value: Settings) => ordered(() => write([['settings', cleanSettings(value)]]));

export function exportJSON(): Promise<string> {
  return ordered(async () => JSON.stringify({
    schema: 1,
    profile: await read('profile', emptyProfile()),
    settings: await read('settings', { ...defaultSettings }),
  }, null, 2));
}

export function importJSON(text: string): Promise<Profile> {
  return ordered(async () => {
    const data = JSON.parse(text);
    if (data?.schema !== 1 || !Array.isArray(data.profile?.books) ||
        typeof data.profile.updated !== 'string' || !data.settings) {
      throw new Error('Choose a Pustak data export.');
    }
    const profile = mergeBooks(emptyProfile(), data.profile.books);
    profile.updated = data.profile.updated;
    const settings = cleanSettings(data.settings);
    await write([['profile', profile], ['settings', settings]]);
    return profile;
  });
}

export function clearAll(): Promise<void> {
  return ordered(async () => {
    // Retry even after a write failed: older records may still be on disk.
    try {
      const { api, store } = await db;
      await api.clear(store);
    } catch (error) {
      if (storageMode === 'indexeddb' || diskWasReadable) throw error;
    }
    memory.clear();
  });
}

let diskWasReadable = false;
export async function checkStorage() {
  await loadProfile();
  if (storageMode === 'indexeddb') diskWasReadable = true;
  return storageMode;
}
