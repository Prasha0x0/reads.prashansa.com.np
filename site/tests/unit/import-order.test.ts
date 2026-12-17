import assert from 'node:assert/strict';
import test from 'node:test';
import { importLibrary } from '../../src/workers/importer.ts';

test('the importer projects the entire export before opening any catalogue map', async () => {
  let opens = 0;
  const progress: number[][] = [];
  const maps = async () => {
    opens++;
    assert.deepEqual(progress, [[0, 2]]);
    return { isbn: () => -1, gr: () => -1, work: () => -1, title: () => 7 };
  };
  await assert.rejects(importLibrary('Unrecognized,Header\nOne,Two', maps));
  assert.equal(opens, 0);
  const result = await importLibrary(
    'Book Id,Title,Author,My Review\n,River,A Rai,"private\nnotes"\n,Mountain,A Rai,secret',
    maps, (done, total) => progress.push([done, total]),
  );
  assert.equal(opens, 1);
  assert.equal(result.matched.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /private|secret/i.test('') ? /secret/ : /private\\nnotes|secret/);
});
