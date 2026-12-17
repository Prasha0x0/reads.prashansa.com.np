import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProfileBook } from '../../src/lib/types.ts';
import * as reader from '../../src/lib/profile.ts';

const book: ProfileBook = { id: 0, shelf: 'read', rating: 2, source: 'import' };

test('a later import updates a rating and preserves other books', () => {
  const initial = reader.mergeBooks(reader.emptyProfile(), [book, { ...book, id: 3 }]);
  const updated = reader.mergeBooks(initial, [{ ...book, rating: 4 }]);
  assert.deepEqual(updated.books.map(({ id, rating }) => [id, rating]), [[0, 4], [3, 2]]);
  assert.equal(initial.books[0].rating, 2);
});

test('thumbs update the same book with ratings five and one', () => {
  let profile = reader.mergeBooks(reader.emptyProfile(), [book]);
  for (const reward of [1, 0] as const) {
    profile = reader.mergeBooks(profile, [reader.thumbBook(0, reward)]);
    assert.deepEqual(profile.books, [{ ...book, rating: reward ? 5 : 1, source: 'thumb' }]);
  }
});

test('blocked IndexedDB supports saving, exporting, clearing and restoring in memory', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true, get() { throw new DOMException('Blocked', 'SecurityError'); },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });
  assert.equal(await reader.checkStorage(), 'memory');
  const profile = reader.mergeBooks(reader.emptyProfile(), [book]);
  const settings = { ...reader.defaultSettings, noExternal: true };
  await reader.saveProfile(profile);
  await reader.saveSettings(settings);
  const backup = await reader.exportJSON();
  await reader.clearAll();
  assert.deepEqual(await reader.loadProfile(), reader.emptyProfile());
  assert.deepEqual(await reader.loadSettings(), reader.defaultSettings);
  await reader.importJSON(backup);
  assert.deepEqual(await reader.loadProfile(), profile);
  assert.deepEqual(await reader.loadSettings(), settings);
  await assert.rejects(reader.importJSON('{"schema":1}'));
  assert.equal(await reader.exportJSON(), backup);
});
