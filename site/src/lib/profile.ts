import type { Profile, ProfileBook, Settings } from './types.ts';
import { shelfKeys } from './shelves.ts';

export interface Unmatched { title: string; author: string; reason: string }
export interface ImportSummary { matched: number; unmatched: Unmatched[] }

export const defaultSettings: Readonly<Settings> = Object.freeze({
  gems: 0, varied: 0, version: null, noExternal: false, theme: 'system',
});

export function emptyProfile(): Profile {
  return { books: [], updated: '' };
}

export let storageMode: 'indexeddb' | 'memory' = 'indexeddb';
export let settingsUnavailable = false;
function database() {
  return import('idb-keyval').then(api => ({ api, store: api.createStore('pustak', 'reader') }));
}
let db: ReturnType<typeof database> | undefined;
let connection: IDBDatabase | undefined;
const memory = new Map<string, unknown>();
let tail = Promise.resolve();

function ordered<T>(operation: () => Promise<T>): Promise<T> {
  const result = tail.then(operation);
  tail = result.then(() => {}, () => {});
  return result;
}

async function access() {
  const { api, store } = await (db ??= database());
  if (!connection) {
    await store('readonly', objectStore => {
      connection = objectStore.transaction.db;
      const opened = connection;
      opened.addEventListener('versionchange', () => {
        opened.close();
        if (connection === opened) {
          connection = undefined;
          db = undefined;
        }
      });
      return Promise.resolve();
    });
  }
  return { api, store };
}

async function read<T>(key: string, fallback: T): Promise<T> {
  if (storageMode === 'indexeddb') {
    try {
      const { api, store } = await access();
      let value: T | undefined = await api.get<T>(key, store);
      if (key === 'settings' && value !== undefined) {
        if (!value || typeof value !== 'object') throw new Error('Unreadable settings.');
        value = cleanSettings(value as Partial<Settings>) as T;
      }
      memory.set(key, value ?? fallback);
    } catch {
      storageMode = 'memory';
    }
  }
  if (key === 'settings' && storageMode === 'memory' && !memory.has(key)) {
    settingsUnavailable = true;
    memory.set(key, { ...defaultSettings, noExternal: true });
  }
  return structuredClone((memory.get(key) ?? fallback) as T);
}

async function write(entries: [string, unknown][], requireCommit = false) {
  if (storageMode === 'indexeddb') {
    try {
      const { api, store } = await access();
      await api.setMany(entries, store);
    } catch (error) {
      if (requireCommit) throw error;
      storageMode = 'memory';
    }
  }
  for (const [key, value] of entries) memory.set(key, structuredClone(value));
}

function cleanBook(book: ProfileBook): ProfileBook {
  const rawShelf: string | undefined = book?.shelf;
  const shelf = rawShelf === 'to-read' ? 'to_read' :
    rawShelf === 'currently-reading' ? 'current' : book?.shelf;
  const rating = book?.rating ?? 0;
  if (!book || !Number.isSafeInteger(book.id) || book.id < 0 ||
      !Number.isInteger(rating) || rating < 0 || rating > 5 ||
      !['read', 'to_read', 'current', 'dnf'].includes(shelf) ||
      !['import', 'pick', 'thumb'].includes(book.source) ||
      (book.date != null && typeof book.date !== 'string') ||
      (book.shelfEdit != null && !shelfKeys.includes(book.shelfEdit)) ||
      (book.ratingEdited !== undefined && typeof book.ratingEdited !== 'boolean')) {
    throw new Error('A book has an invalid id, shelf or rating.');
  }
  const result: ProfileBook = { id: book.id, rating, shelf, source: book.source };
  if (book.date) result.date = book.date;
  if (book.shelfEdit !== undefined) result.shelfEdit = book.shelfEdit;
  if (book.ratingEdited) result.ratingEdited = true;
  for (const key of ['title', 'authors', 'isbn', 'isbn13'] as const) {
    if (typeof book[key] === 'string') result[key] = book[key];
  }
  for (const key of ['year', 'coverId'] as const) {
    if (book[key] === null || Number.isSafeInteger(book[key])) result[key] = book[key];
  }
  return result;
}

export function mergeBooks(profile: Profile, additions: ProfileBook[]): Profile {
  const books = new Map(profile.books.map(book => [book.id, book]));
  for (const addition of additions) {
    const book = cleanBook(addition);
    const old = books.get(book.id);
    if (old && book.source === 'import') {
      const merged = { ...old, ...book };
      if (old.shelfEdit !== undefined) {
        merged.shelfEdit = old.shelfEdit;
        if (old.shelfEdit && book.shelf !== 'dnf') merged.shelf = old.shelfEdit;
      }
      if (old.ratingEdited || !book.rating) merged.rating = old.rating;
      if (old.shelf === 'dnf') merged.shelf = 'dnf';
      books.set(book.id, merged);
    } else books.set(book.id, old ? { ...old, ...book } : book);
  }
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

function normalize(profile: Profile): Profile {
  return { ...mergeBooks(emptyProfile(), profile.books), updated: profile.updated };
}

export const loadProfile = () => ordered(async () => normalize(await read('profile', emptyProfile())));
export const loadSettings = () => ordered(() => read<Settings>('settings', { ...defaultSettings }));
export const loadImportSummary = () => ordered(() => read<ImportSummary | null>('importSummary', null));

export function saveProfile(value: Profile, summary?: ImportSummary | null, requireCommit = false) {
  const entries: [string, unknown][] = [['profile', value]];
  if (summary !== undefined) entries.push(['importSummary', summary]);
  return ordered(() => write(entries, requireCommit));
}

export const saveSettings = (value: Settings) => ordered(() => write([['settings', cleanSettings(value)]]));

export function exportJSON(): Promise<string> {
  return ordered(async () => JSON.stringify({
    schema: 1,
    profile: normalize(await read('profile', emptyProfile())),
    settings: await read('settings', { ...defaultSettings }),
  }, null, 2));
}

export function importJSON(text: string, { keepSummary = false } = {}): Promise<Profile> {
  return ordered(async () => {
    const data = JSON.parse(text);
    if (data?.schema !== 1 || !Array.isArray(data.profile?.books) ||
        typeof data.profile.updated !== 'string' || !data.settings) {
      throw new Error('Choose a Pustak data export.');
    }
    const profile = normalize(data.profile);
    const settings = cleanSettings(data.settings);
    const entries: [string, unknown][] = [['profile', profile], ['settings', settings]];
    if (!keepSummary) entries.push(['importSummary', null]);
    await write(entries);
    return profile;
  });
}

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    connection?.close();
    connection = undefined;
    db = undefined;
    const request = indexedDB.deleteDatabase('pustak');
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Another tab is keeping the library open.'));
  });
}

async function deleteCaches() {
  if (!('caches' in globalThis)) return;
  const registration = await globalThis.navigator?.serviceWorker?.getRegistration();
  const installing = registration?.installing;
  if (installing) {
    await new Promise<void>(resolve => {
      const check = () => {
        if (installing.state === 'installing') return;
        installing.removeEventListener('statechange', check);
        resolve();
      };
      installing.addEventListener('statechange', check);
      check();
    });
  }
  const worker = registration?.active;
  if (worker) {
    const channel = new MessageChannel();
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Offline worker did not answer.')), 8000);
        channel.port1.onmessage = event => {
          clearTimeout(timer);
          if (event.data?.ok) resolve();
          else reject(Error('Offline files could not be deleted.'));
        };
        worker.postMessage('clear-caches', [channel.port2]);
      });
      return;
    } catch {
      // A page can still be controlled by a worker from an older deployment.
    } finally {
      channel.port1.close();
    }
  }
  const names = await caches.keys();
  await Promise.all(names.filter(name => name.startsWith('pustak-')).map(name => caches.delete(name)));
}

export function clearAll(): Promise<void> {
  return ordered(async () => {
    const results = await Promise.allSettled([deleteDatabase(), deleteCaches()]);
    memory.clear();
    if (results.some(result => result.status === 'rejected')) {
      storageMode = 'memory';
      settingsUnavailable = true;
      throw new Error('The browser could not delete all saved data. Close other Pustak tabs and try again.');
    }
    settingsUnavailable = false;
    storageMode = 'indexeddb';
  });
}

export async function checkStorage() {
  await loadProfile();
  return storageMode;
}
