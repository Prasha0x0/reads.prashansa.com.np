import type { ProfileBook, Settings, Pick } from '../lib/types.ts';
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

let persistenceRequested = false;
async function saveBooks(books: ProfileBook[], imported?: data.ImportSummary) {
  profile = data.mergeBooks(profile, books);
  if (imported !== undefined) summary = imported;
  const saved = data.saveProfile(profile, imported);
  active = true;
  changed();
  if (!persistenceRequested) {
    persistenceRequested = true;
    void navigator.storage?.persist?.().catch(() => {});
  }
  await saved;
  emit('storage-mode', data.storageMode);
}

export async function addBooks(books: ProfileBook[]) {
  await ready;
  await saveBooks(books);
}

export const addBook = (book: ProfileBook) => addBooks([book]);

export async function getSettings(): Promise<Settings> {
  await ready;
  return settings;
}

export async function setBookShelf(id: number, shelf: ProfileBook['shelf'], _fromSearch = false) {
  await addBook({ id, rating: 0, shelf, source: 'pick', date: new Date().toISOString() });
}

export async function finishImport(books: ProfileBook[], unmatched: data.Unmatched[]) {
  await ready;
  await saveBooks(books, { matched: books.length, unmatched });
}

export async function removeBook(id: number) {
  await ready;
  profile = { books: profile.books.filter(book => book.id !== id), updated: new Date().toISOString() };
  const empty = profile.books.length === 0;
  if (empty) summary = null;
  const saved = data.saveProfile(profile, empty ? null : undefined);
  changed();
  await saved;
}

export async function vote(id: number, reward: 0 | 1) {
  await ready;
  // Schedule feedback before the recommendation triggered by the profile change.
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

export async function restore(text: string, { keepSummary = false } = {}) {
  await ready;
  const restored = await data.importJSON(text, { keepSummary });
  const restoredSettings = await data.loadSettings();
  settings = restoredSettings;
  profile = restored;
  if (!keepSummary) summary = null;
  resetScorer();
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
}

document.addEventListener('change', event => {
  if (event.target instanceof HTMLSelectElement && event.target.id === 'theme') {
    void updateSettings({ theme: event.target.value as Settings['theme'] });
  }
});
