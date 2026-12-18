import assert from 'node:assert/strict';
import test from 'node:test';
import { displaySubjects, previewOrder, subjectLabel } from '../../src/lib/book-display.ts';

test('catalogue headings share display labels while the source keeps its original spelling', () => {
  const terms = ['Holocaust, Jewish (1939-1945)', 'girls, fiction', 'Girls, fiction', 'Philosophie'];
  assert.deepEqual(displaySubjects(terms), {
    tag: 'Girls in fiction', others: ['Holocaust', 'Philosophy'],
  });
  assert.equal(terms[0], 'Holocaust, Jewish (1939-1945)');
  assert.equal(subjectLabel('Holocaust, Jewish'), 'Holocaust');
  assert.equal(subjectLabel('Girls -- fiction.'), 'Girls in fiction');
  assert.equal(subjectLabel('Mountains, fiction'), 'Mountains');
  assert.equal(subjectLabel('Nepal -- Fiction'), 'Nepal');
  assert.equal(subjectLabel('Science fiction'), 'Science fiction');
});

test('subject translations match whole words and accept decomposed accents', () => {
  assert.equal(subjectLabel('philosophie'), 'Philosophy');
  assert.equal(subjectLabel('Ficcio\u0301n'), 'Fiction');
  assert.equal(subjectLabel('Roman'), 'Novel');
  assert.equal(subjectLabel('Roman history'), 'Roman history');
  assert.equal(subjectLabel('Roman policier'), 'Roman policier');
});

test('the two phone preview slots prefer discoveries and show all retains library books', () => {
  const ranked = [1, 2, 3, 4, 5, 6].map(id => ({ id }));
  const ordered = previewOrder(ranked, new Set([1, 3, 4]));
  assert.deepEqual(ordered.slice(0, 2), [ranked[1], ranked[4]]);
  assert.deepEqual(ordered.map(book => book.id), [2, 5, 6, 1, 3, 4]);
  assert.deepEqual(previewOrder(ranked, new Set([1, 2, 3, 4, 5])).slice(0, 2), [ranked[5], ranked[0]]);
  assert.deepEqual(previewOrder(ranked, new Set()), ranked);
  assert.deepEqual(ranked.map(book => book.id), [1, 2, 3, 4, 5, 6]);
});
