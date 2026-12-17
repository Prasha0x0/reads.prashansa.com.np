import type { ProfileBook, Settings, Pick, Version } from '../lib/types.ts';
import * as data from '../lib/profile.ts';

export let profile = data.emptyProfile();
export let settings: Settings = { ...data.defaultSettings };
export interface Unmatched { title: string; author: string; reason: string }
export let summary: { matched: number; unmatched: Unmatched[] } | null = null;
export interface Result { pass: 1 | 2; picks: Pick[]; thin: boolean }
export let latest: Result | null = null;
export { storageMode, exportJSON } from '../lib/profile.ts';

export function emit(name: string, detail?: unknown) {
  document.dispatchEvent(new CustomEvent(`pustak:${name}`, { detail }));
}

export const ready = (async () => {
  await data.checkStorage();
  [profile, settings] = await Promise.all([data.loadProfile(), data.loadSettings()]);
  // Base also provides a theme selector on pages without the reader controls.
  try {
    const theme = localStorage.getItem('pustak-theme');
    if (theme === 'dark' || theme === 'light' || theme === 'system') settings.theme = theme;
  } catch {}
  applyTheme();
  emit('settings-changed', settings);
  emit('profile-changed', profile);
})();

function applyTheme() {
  if (settings.theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = settings.theme;
  const header = document.querySelector<HTMLSelectElement>('#theme');
  if (header) header.value = settings.theme;
}

let worker: Worker | undefined;
let generation = 0;
let revision = 0;
let running = false;
let active = false;
let requested = false;
let workerVersion: Version | undefined;

function stopWorker() {
  generation++;
  worker?.terminate();
  worker = undefined;
  workerVersion = undefined;
  running = false;
  latest = null;
}

function reportFailure(message: string) {
  stopWorker();
  emit('score-error', message);
}

async function recommend() {
  if (!active || !requested || running || (!profile.books.length && !summary)) return;
  running = true;
  const token = generation;
  const request = revision;
  try {
    if (!worker) {
      const { loadManifest } = await import('../lib/manifest.ts');
      const manifest = await loadManifest();
      if (generation !== token) return;
      const versions = Object.keys(manifest.versions) as Version[];
      const version = settings.version ?? versions.find(v => manifest.versions[v]?.default);
      if (!version || !manifest.versions[version]) throw new Error('Version unavailable.');
      worker = new Worker(new URL('../workers/scorer.ts', import.meta.url), { type: 'module' });
      workerVersion = version;
      worker.postMessage({ type: 'init', version });
    }
    worker.onerror = () => {
      if (generation === token) reportFailure('The picks worker stopped.');
    };
    worker.onmessage = ({ data: message }) => {
      if (generation !== token) return;
      if (message.type === 'error') {
        reportFailure(String(message.what));
      } else if (message.type === 'progress') {
        emit('score-progress', message);
      } else if (message.type === 'picks') {
        if (request === revision) {
          latest = { picks: message.picks, pass: message.pass, thin: message.thin };
          emit('picks', latest);
        }
        if (message.pass === 2) {
          running = false;
          if (request !== revision) void recommend();
        }
      }
    };
    worker.postMessage({
      type: 'recommend', profile: profile.books,
      settings: { gems: settings.gems, varied: settings.varied, k: 50 },
    });
  } catch {
    if (generation === token) reportFailure('The files for these picks could not load.');
  }
}

export async function activate() {
  await ready;
  active = true;
  requested = true;
  void recommend();
}

function changed() {
  revision++;
  emit('profile-changed', profile);
  if (!profile.books.length && !summary) {
    stopWorker();
    emit('reset-picks');
  } else {
    requested = true;
    void recommend();
  }
}

let persistenceRequested = false;
export async function addBooks(books: ProfileBook[]) {
  await ready;
  profile = data.mergeBooks(profile, books);
  const saved = data.saveProfile(profile);
  active = true;
  changed();
  if (!persistenceRequested) {
    persistenceRequested = true;
    void navigator.storage?.persist?.().catch(() => {});
  }
  await saved;
  emit('storage-mode', data.storageMode);
}

export const addBook = (book: ProfileBook) => addBooks([book]);

export async function getSettings(): Promise<Settings> {
  await ready;
  return settings;
}

/** Add a book from a search or a book page ("I've read it", "Want to read"). */
export async function setBookShelf(id: number, shelf: ProfileBook['shelf'], _fromSearch = false) {
  await addBook({ id, rating: 0, shelf, source: 'pick', date: new Date().toISOString() });
}

let lookupWorker: Promise<Worker> | undefined;
/**
 * A scorer Worker for book-page lookups ("similar" messages). It is separate from the
 * recommendation Worker, so the two message streams never mix.
 */
export function getScorer(): Promise<Worker> {
  lookupWorker ??= (async () => {
    await ready;
    const { loadManifest } = await import('../lib/manifest.ts');
    const manifest = await loadManifest();
    const versions = Object.keys(manifest.versions) as Version[];
    const version = settings.version ?? versions.find(v => manifest.versions[v]?.default);
    if (!version || !manifest.versions[version]) throw new Error('Version unavailable.');
    const created = new Worker(new URL('../workers/scorer.ts', import.meta.url), { type: 'module' });
    created.postMessage({ type: 'init', version });
    return created;
  })();
  lookupWorker.catch(() => { lookupWorker = undefined; });
  return lookupWorker;
}

export async function finishImport(books: ProfileBook[], unmatched: Unmatched[]) {
  await ready;
  summary = { matched: books.length, unmatched };
  await addBooks(books);
}

export async function removeBook(id: number) {
  await ready;
  profile = { books: profile.books.filter(book => book.id !== id), updated: new Date().toISOString() };
  if (!profile.books.length) summary = null;
  const saved = data.saveProfile(profile);
  changed();
  await saved;
}

export async function vote(id: number, reward: 0 | 1) {
  await ready;
  worker?.postMessage({ type: 'feedback', id, reward });
  await addBook(data.thumbBook(id, reward));
}

export async function updateSettings(patch: Partial<Settings>) {
  await ready;
  const previous = settings;
  settings = { ...previous, ...patch };
  if (previous.version !== settings.version && settings.version !== workerVersion) {
    stopWorker();
    emit('reset-picks');
  }
  if (previous.theme !== settings.theme) {
    applyTheme();
    try { localStorage.setItem('pustak-theme', settings.theme); } catch {}
  }
  const saved = data.saveSettings(settings);
  emit('settings-changed', settings);
  if (previous.version !== settings.version || previous.gems !== settings.gems ||
      previous.varied !== settings.varied) {
    revision++;
    void recommend();
  }
  await saved;
  emit('storage-mode', data.storageMode);
}

export async function restore(text: string) {
  await ready;
  const restored = await data.importJSON(text);
  stopWorker();
  emit('reset-picks');
  settings = await data.loadSettings();
  profile = restored;
  summary = null;
  try { localStorage.setItem('pustak-theme', settings.theme); } catch {}
  applyTheme();
  emit('settings-changed', settings);
  active = true;
  changed();
}

export async function clearAll() {
  await ready;
  emit('clearing');
  await data.clearAll();
  stopWorker();
  requested = false;
  summary = null;
  profile = data.emptyProfile();
  settings = { ...data.defaultSettings };
  try { localStorage.removeItem('pustak-theme'); } catch {}
  applyTheme();
  emit('reset-picks');
  emit('settings-changed', settings);
  emit('profile-changed', profile);
}

document.addEventListener('change', event => {
  if (event.target instanceof HTMLSelectElement && event.target.id === 'theme') {
    void updateSettings({ theme: event.target.value as Settings['theme'] });
  }
});
