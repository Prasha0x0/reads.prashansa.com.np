import type { CatalogueRow, ProfileBook, ReadingShelf, Settings, Pick } from '../lib/types.ts';
import type { ScoreCommand, ScoreReply } from '../lib/scorer-protocol.ts';
import * as data from '../lib/profile.ts';

export let profile = data.emptyProfile();
export let settings: Settings = { ...data.defaultSettings };
export type { Unmatched } from '../lib/profile.ts';
export let summary: data.ImportSummary | null = null;
export interface Result { req: number; built: string; pass: 1 | 2; picks: Pick[]; thin: boolean }
export let latest: Result | null = null;
export { storageMode, exportJSON } from '../lib/profile.ts';

export function emit(name: string, detail?: unknown) {
  if (name === 'profile-changed') {
    try {
      localStorage.setItem('pustak-has-books', profile.books.length ? '1' : '0');
    } catch {}
    const root = document.documentElement;
    if (root.dataset.checkShelf) {
      if (profile.books.length) root.dataset.shortFilm = 'true';
      delete root.dataset.checkShelf;
    }
  }
  document.dispatchEvent(new CustomEvent(`pustak:${name}`, { detail }));
}

export const ready = (async () => {
  await data.checkStorage();
  [profile, settings, summary] = await Promise.all([
    data.loadProfile(), data.loadSettings(), data.loadImportSummary(),
  ]);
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
let initialized: Promise<ScoreReply> | undefined;
let nextReq = 0;
let revision = 0;
let active = false;
let running = false;
let seed: number | undefined;
const pending = new Map<number, {
  resolve: (reply: ScoreReply) => void;
  reject: (error: Error) => void;
  update?: (reply: ScoreReply) => void;
}>();

function workerSeed() {
  if (seed === undefined) {
    try {
      const saved = sessionStorage.getItem('pustak-bandit');
      if (saved && /^\d{1,10}$/.test(saved)) seed = Number(saved) >>> 0;
    } catch {}
    seed ??= crypto.getRandomValues(new Uint32Array(1))[0];
  }
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  try { sessionStorage.setItem('pustak-bandit', String(seed)); } catch {}
  return seed;
}

function stopWorker(message = 'Scorer request superseded.') {
  worker?.terminate();
  worker = undefined;
  initialized = undefined;
  for (const waiter of pending.values()) waiter.reject(new Error(message));
  pending.clear();
}

function receive({ data: reply }: MessageEvent<ScoreReply>) {
  const waiter = pending.get(reply.req);
  if (!waiter) return;
  if (reply.type === 'error') {
    pending.delete(reply.req);
    waiter.reject(new Error(reply.what));
    return;
  }
  waiter.update?.(reply);
  if (reply.type === 'progress' || (reply.type === 'picks' && reply.pass === 1)) return;
  pending.delete(reply.req);
  waiter.resolve(reply);
}

function send(source: Worker, command: ScoreCommand, update?: (reply: ScoreReply) => void) {
  const req = ++nextReq;
  return new Promise<ScoreReply>((resolve, reject) => {
    pending.set(req, { resolve, reject, update });
    try { source.postMessage({ ...command, req }); }
    catch (error) { pending.delete(req); reject(error); }
  });
}

/** Submit a recommendation, related-book lookup or vibe query to the tab's shared scorer. */
export async function score(command: Exclude<ScoreCommand, {type: 'init'}>,
                            update?: (reply: ScoreReply) => void) {
  const generation = scorerGeneration;
  await ready;
  if (generation !== scorerGeneration) throw new Error('Scorer request superseded.');
  if (!worker) {
    const created = new Worker(new URL('../workers/scorer.ts', import.meta.url), { type: 'module' });
    worker = created;
    created.onmessage = receive;
    created.onerror = () => {
      if (worker === created) stopWorker('The scorer stopped.');
    };
    initialized = send(created, { type: 'init', version: settings.version, seed: workerSeed() });
    initialized.catch(() => { if (worker === created) stopWorker(); });
  }
  const source = worker;
  await initialized;
  if (worker !== source || generation !== scorerGeneration) throw new Error('Scorer request superseded.');
  return send(source, command, update);
}

let scorerGeneration = 0;
function invalidate() {
  revision++;
  latest = null;
  emit('score-request');
}

function resetScorer() {
  scorerGeneration++;
  invalidate();
  stopWorker();
  emit('reset-picks');
}

async function recommend() {
  if (!active || running || (!profile.books.length && !summary)) return;
  running = true;
  const current = revision;
  try {
    await score({
      type: 'recommend', profile: profile.books,
      settings: { gems: settings.gems, varied: settings.varied, k: 50 },
    }, reply => {
      if (current !== revision) return;
      if (reply.type === 'progress') emit('score-progress', reply);
      if (reply.type === 'picks' && reply.built) {
        latest = { req: reply.req, built: reply.built, picks: reply.picks, pass: reply.pass, thin: reply.thin };
        emit('picks', latest);
      }
    });
  } catch (error) {
    if (current === revision) emit('score-error', error instanceof Error ? error.message : 'Picks could not load.');
  } finally {
    running = false;
    if (revision !== current) void recommend();
  }
}

/** Retry from a fresh manifest when the catalogue Worker cannot serve the scored release. */
export function refreshPicks(req: number) {
  if (latest?.req !== req) return;
  resetScorer();
  void recommend();
}

export async function activate() {
  await ready;
  active = true;
  invalidate();
  void recommend();
}

function changed() {
  invalidate();
  emit('profile-changed', profile);
  if (!profile.books.length && !summary) emit('reset-picks');
  else void recommend();
}

let mutations = ready;
function mutate<T>(operation: () => Promise<T>): Promise<T> {
  const next = mutations.then(operation);
  mutations = next.then(() => {}, () => {});
  return next;
}

let persistenceRequested = false;
function requestPersistence() {
  if (persistenceRequested) return;
  persistenceRequested = true;
  void navigator.storage?.persist?.().catch(() => {});
}

async function saveBooks(books: ProfileBook[], imported?: data.ImportSummary) {
  profile = data.mergeBooks(profile, books);
  if (imported !== undefined) summary = imported;
  const saved = data.saveProfile(profile, imported);
  active = true;
  changed();
  requestPersistence();
  await saved;
  emit('storage-mode', data.storageMode);
}

export function addBooks(books: ProfileBook[]) {
  return mutate(() => saveBooks(books));
}

export const addBook = (book: ProfileBook) => addBooks([book]);

export async function getSettings(): Promise<Settings> {
  await ready;
  return settings;
}

type BookDetails = Partial<PickDetails>;
type PickDetails = globalThis.Pick<CatalogueRow, 'title' | 'authors' | 'year' | 'coverId' | 'isbn' | 'isbn13'>;

export function shelfDetails(row: BookDetails): BookDetails {
  return {
    title: row.title, authors: row.authors, year: row.year, coverId: row.coverId,
    ...(row.isbn ? { isbn: row.isbn } : {}), ...(row.isbn13 ? { isbn13: row.isbn13 } : {}),
  };
}

export type UndoShelf = () => Promise<void>;

async function commitBook(id: number, book: ProfileBook | undefined) {
  const previous = profile;
  const books = previous.books.filter(entry => entry.id !== id);
  const index = previous.books.findIndex(entry => entry.id === id);
  if (book) books.splice(index < 0 ? books.length : index, 0, book);
  profile = { books, updated: new Date().toISOString() };
  emit('profile-changed', profile);
  try {
    await data.saveProfile(profile, undefined, true);
  } catch (error) {
    profile = previous;
    emit('profile-changed', profile);
    throw error;
  }
  invalidate();
  void recommend();
  requestPersistence();
  emit('storage-mode', data.storageMode);
}

function editBook(id: number, update: (book?: ProfileBook) => ProfileBook | undefined): Promise<UndoShelf> {
  return mutate(async () => {
    const previous = profile.books.find(book => book.id === id);
    const next = update(previous);
    await commitBook(id, next);
    return () => mutate(async () => {
      if (profile.books.find(book => book.id === id) !== next) {
        throw new Error('This book has changed since the edit.');
      }
      await commitBook(id, previous);
    });
  });
}

export function moveToShelf(id: number, shelf: ReadingShelf, details?: BookDetails) {
  return editBook(id, previous => ({
    id, source: 'pick', date: new Date().toISOString(), rating: 0, ...previous, ...details,
    shelf: previous?.shelf === 'dnf' ? 'dnf' : shelf, shelfEdit: shelf,
  }));
}

export async function setBookShelf(id: number, shelf: ProfileBook['shelf'], _fromSearch = false) {
  if (shelf === 'dnf') await addBook({ id, rating: 0, shelf, source: 'pick' });
  else await moveToShelf(id, shelf);
}

export function removeFromShelf(id: number) {
  return editBook(id, previous => previous && previous.source !== 'pick'
    ? { ...previous, shelfEdit: null } : undefined);
}

export function rateBook(id: number, rating: number, details?: BookDetails) {
  return editBook(id, previous => {
    if (!previous || !Number.isInteger(rating) || rating < 0 || rating > 5) {
      throw new Error('Choose a rating from 1 to 5, or Unrated.');
    }
    return { ...previous, ...details, rating, ratingEdited: true };
  });
}

export function finishImport(books: ProfileBook[], unmatched: data.Unmatched[]) {
  return mutate(() => saveBooks(books, { matched: books.length, unmatched }));
}

export function removeBook(id: number) {
  return mutate(async () => {
    profile = { books: profile.books.filter(book => book.id !== id), updated: new Date().toISOString() };
    const empty = profile.books.length === 0;
    if (empty) summary = null;
    const saved = data.saveProfile(profile, empty ? null : undefined);
    changed();
    await saved;
  });
}

export async function vote(id: number, reward: 0 | 1) {
  await ready;
  const feedback = score({ type: 'feedback', id, reward });
  await Promise.all([feedback, addBook(data.thumbBook(id, reward))]);
}

export async function updateSettings(patch: Partial<Settings>) {
  await ready;
  const previous = settings;
  settings = { ...previous, ...patch };
  const versionChanged = previous.version !== settings.version;
  const rankingChanged = versionChanged || previous.gems !== settings.gems || previous.varied !== settings.varied;
  if (versionChanged) resetScorer();
  else if (rankingChanged) invalidate();
  if (previous.theme !== settings.theme) {
    applyTheme();
    try { localStorage.setItem('pustak-theme', settings.theme); } catch {}
  }
  const saved = data.saveSettings(settings);
  emit('settings-changed', settings);
  if (rankingChanged) void recommend();
  await saved;
  emit('storage-mode', data.storageMode);
}

export function restore(text: string, { keepSummary = false } = {}) {
  return mutate(async () => {
    profile = await data.importJSON(text, { keepSummary });
    settings = await data.loadSettings();
    if (!keepSummary) summary = null;
    resetScorer();
    try { localStorage.setItem('pustak-theme', settings.theme); } catch {}
    applyTheme();
    emit('settings-changed', settings);
    active = true;
    changed();
  });
}

export function clearAll() {
  return mutate(async () => {
    emit('clearing');
    await data.clearAll();
    active = false;
    summary = null;
    profile = data.emptyProfile();
    settings = { ...data.defaultSettings };
    resetScorer();
    try { localStorage.removeItem('pustak-theme'); } catch {}
    try { sessionStorage.removeItem('pustak-bandit'); } catch {}
    seed = undefined;
    applyTheme();
    emit('settings-changed', settings);
    emit('profile-changed', profile);
  });
}

document.addEventListener('change', event => {
  if (event.target instanceof HTMLSelectElement && event.target.id === 'theme') {
    void updateSettings({ theme: event.target.value as Settings['theme'] });
  }
});
