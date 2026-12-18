import assert from 'node:assert/strict';
import test from 'node:test';
import { cardTitle, formatYear } from '../../src/lib/book-display.ts';

test('card captions use the English title and preserve the detail title', () => {
  const book = { title: 'El Buen Nombre (Lingua Franca)', displayTitle: 'The Namesake' };
  assert.equal(cardTitle(book), 'The Namesake');
  assert.equal(book.title, 'El Buen Nombre (Lingua Franca)');
  assert.equal(cardTitle({ ...book, displayTitle: ' ' }), book.title);
});

test('work years distinguish BC, early and modern dates and omit missing dates', () => {
  assert.equal(formatYear(-750), 'c. 750 BC');
  assert.equal(formatYear(1), 'c. 1');
  assert.equal(formatYear(999), 'c. 999');
  assert.equal(formatYear(1000), '1000');
  assert.equal(formatYear(2003), '2003');
  assert.equal(formatYear(null), '');
  assert.equal(formatYear(undefined), '');
});
