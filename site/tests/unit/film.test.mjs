import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { timeline } from '../../src/scene/timeline.ts';
import { scoreShelf } from '../../scripts/film-shelf.mjs';

test('film loops and builds the example shelf before its picks', () => {
  assert.deepEqual(timeline(0), timeline(24));
  assert.equal(timeline(5).shelf, 0);
  assert.equal(timeline(11).shelf, 1);
  assert.equal(timeline(11).picks, 0);
  assert.equal(timeline(20).reason, 1);
});
test('the locked scorer reproduces every film pick and explanation', async () => {
  assert.deepEqual(await scoreShelf(), JSON.parse(await readFile(new URL('../../src/data/film-shelf.json', import.meta.url))));
});
