import assert from 'node:assert/strict';
import test from 'node:test';
import { createSearchIndex } from '../../src/workers/search.ts';

test('search_typo_finds_title', () => {
  const index = createSearchIndex();
  index.addAll([
    { id: 1, title: 'Harry Potter and the Chamber of Secrets', authors: 'J. K. Rowling' },
    { id: 2, title: 'Harry at Sea', authors: 'River Stone' },
  ]);
  assert.equal(index.search('harry poter')[0]?.id, 1);
  assert.equal(index.search('poter')[0]?.id, 1);
});

test('search_devanagari', () => {
  const index = createSearchIndex();
  index.addAll([
    { id: 4, title: 'शिरीषको फूल', authors: 'पारिजात' },
    { id: 5, title: 'नदीको कथा', authors: 'राम' },
  ]);
  const [hit] = index.search('शिरीषको');
  assert.equal(hit?.id, 4);
  assert.deepEqual(hit?.terms, ['शिरीषको']);
  assert.equal(index.search('पारिजात')[0]?.id, 4);
});
