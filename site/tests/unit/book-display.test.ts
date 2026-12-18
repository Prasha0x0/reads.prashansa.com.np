import assert from 'node:assert/strict';
import test from 'node:test';
import { distinctWorks, pickLine, repeats, sharedShare, subjectLabel, workKey } from '../../src/lib/book-display.ts';

const wiki = 'Romeo and Juliet is a tragedy written by William Shakespeare early in his career about the '
  + 'romance between two Italian youths from feuding families. It was among Shakespeare\'s most popular plays.';

test('summary_repeating_description_is_one_block', () => {
  assert.equal(repeats(wiki, wiki), true);
  // Copied text with other punctuation, case and one more sentence still repeats.
  const copied = `${wiki.toUpperCase().replaceAll('.', ';')} A new edition with notes.`;
  assert.equal(repeats(copied, wiki), true);
  assert.ok(sharedShare(copied, wiki) > 0.9);
});

test('different_summaries_of_one_book_are_both_shown', () => {
  const own = 'Shakespeare\'s play of two young lovers in Verona, whose families feud, and of the deaths '
    + 'that end the feud. This edition has notes for students.';
  assert.equal(repeats(own, wiki), false);
  assert.equal(sharedShare('', wiki), 0);
  assert.equal(sharedShare('Romeo', wiki), 0);
});

test('work_key_ignores_case_articles_punctuation_and_parentheses', () => {
  const key = workKey('Romeo and Juliet');
  assert.equal(workKey('Romeo & Juliet (adaptation)'), key);
  assert.equal(workKey('ROMEO AND JULIET [Graphic novel]'), key);
  assert.equal(workKey('The Tempest'), workKey('Tempest'));
  assert.equal(workKey('Les Misérables'), workKey('Les Miserables'));
  assert.notEqual(workKey('Hamlet'), key);
  // Devanagari vowel signs stay, so different titles keep different keys.
  assert.notEqual(workKey('राम'), workKey('रम'));
  assert.ok(workKey('(adaptation)'));
});

test('neighbour_shelf_keeps_one_book_per_work', () => {
  const book = (id: number, title: string) => ({ id, work: `OL${id}W`, title });
  const current = book(1, 'Romeo and Juliet');
  const found = [
    book(2, 'Romeo and Juliet (adaptation)'), book(3, 'Hamlet'), book(1, 'Romeo and Juliet'),
    book(4, 'Hamlet (Graphic novel)'), book(5, 'Othello'), { id: 6, work: 'OL1W', title: 'Other title' },
    book(7, 'Macbeth'), book(8, 'King Lear'),
  ];
  assert.deepEqual(distinctWorks(current, found, 3).map(item => item.id), [3, 5, 7]);
  assert.deepEqual(distinctWorks(current, found, 10).map(item => item.id), [3, 5, 7, 8]);
});

test('subject_labels_use_title_case_without_changing_capitals', () => {
  assert.equal(subjectLabel('young lovers'), 'Young Lovers');
  assert.equal(subjectLabel('drama'), 'Drama');
  assert.equal(subjectLabel('history of the city'), 'History of the City');
  assert.equal(subjectLabel('old man and the sea'), 'old man and the sea');
  assert.equal(subjectLabel('star-crossed lovers, verona (italy)'), 'Star-crossed Lovers, Verona (Italy)');
  assert.equal(subjectLabel('British and Irish drama'), 'British and Irish drama');
  assert.equal(subjectLabel('  nepali   poetry '), 'Nepali Poetry');
});

test('pick_reason_becomes_one_plain_line', () => {
  assert.equal(pickLine('Similar to Middlemarch'), 'In your picks: similar to Middlemarch');
  assert.equal(pickLine('Often read with Emma'), 'In your picks: often read with Emma');
  assert.equal(pickLine('Because you rated Emma 5 stars'), 'In your picks because you rated Emma 5 stars');
  assert.equal(pickLine('BBC reading list'), 'In your picks: BBC reading list');
  assert.equal(pickLine('  Popular\nwith   readers '), 'In your picks: popular with readers');
  assert.equal(pickLine('   '), '');
  assert.equal(Array.from(pickLine('x'.repeat(200))).length, 'In your picks: '.length + 80);
});
