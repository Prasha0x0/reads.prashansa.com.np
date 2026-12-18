import assert from 'node:assert/strict';
import test from 'node:test';
import { distinctWorks, pickLine, repeats, sharedShare, subjectLabel, workKey } from '../../src/lib/book-display.ts';

const wiki = 'Romeo and Juliet is a tragedy written by William Shakespeare early in his career about the '
  + 'romance between two Italian youths from feuding families. It was among Shakespeare\'s most popular plays.';

test('summary_repeating_description_is_one_block', () => {
  assert.equal(repeats(wiki, wiki), true);
  assert.equal(repeats('这是一个故事。', '这是一个故事。'), true);
  assert.equal(repeats('Café', ' Cafe\u0301 '), true);
  assert.equal(repeats('', ' '), false);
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

test('work_key_recognizes_known_edition_labels', () => {
  const key = workKey('Romeo and Juliet');
  assert.equal(workKey('Romeo & Juliet (adaptation)'), key);
  assert.equal(workKey('ROMEO AND JULIET [Graphic novel]'), key);
  assert.equal(workKey('The Tempest'), workKey('Tempest'));
  assert.equal(workKey('Les Misérables'), workKey('Les Miserables'));
  assert.notEqual(workKey('Hamlet'), key);
  assert.ok(workKey('(adaptation)'));
});

test('work_key_retains_numbers_qualifiers_and_scripts', () => {
  for (const [left, right] of [
    ['1984', '1985'], ['Volume ²', 'Volume 2'], ['Part 1.2', 'Part 12'],
    ['Dune (Book 1)', 'Dune (Book 2)'], ['Dune [Part IV]', 'Dune [Part VI]'],
    ['To the Lighthouse', 'To Lighthouse'], ['राम', 'रम'], ['Й', 'И'],
    ['A', 'А'], ['一', '二'],
  ]) assert.notEqual(workKey(left), workKey(right));
});

test('neighbour_shelf_keeps_one_book_per_work', () => {
  const book = (id: number, title: string) => ({ id, work: `OL${id}W`, title, authors: 'William Shakespeare' });
  const current = book(1, 'Romeo and Juliet');
  const found = [
    book(2, 'Romeo and Juliet (adaptation)'), book(3, 'Hamlet'), book(1, 'Romeo and Juliet'),
    book(4, 'Hamlet (Graphic novel)'), book(5, 'Othello'), { ...book(6, 'Other title'), work: 'OL1W' },
    { ...book(9, 'Another title'), work: 'OL3W' }, book(7, 'Macbeth'), book(8, 'King Lear'),
  ];
  assert.deepEqual(distinctWorks(current, found, 3).map(item => item.id), [3, 5, 7]);
  assert.deepEqual(distinctWorks(current, found, 10).map(item => item.id), [3, 5, 7, 8]);
});

test('matching_titles_require_a_matching_known_author', () => {
  const book = (id: number, authors: string | null) => ({ id, work: `OL${id}W`, title: 'Home', authors });
  const found = [book(2, 'Toni Morrison'), book(3, null), book(4, null), book(5, 'Marilynne Robinson')];
  assert.deepEqual(distinctWorks(book(1, 'Marilynne Robinson'), found, 6), found.slice(0, 3));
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
