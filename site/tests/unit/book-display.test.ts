import assert from 'node:assert/strict';
import test from 'node:test';
import {
  displaySubjects, distinctWorks, neighbourShelves, pickLine, repeats, sharedShare, subjectLabel, workKey,
} from '../../src/lib/book-display.ts';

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

test('both_shelves_use_original_ranks_and_backfill_in_order', () => {
  const book = (id: number, title: string) => ({ id, work: `OL${id}W`, title, authors: 'William Shakespeare' });
  const own = book(1, 'Romeo and Juliet');
  const hamlet = book(2, 'Hamlet');
  const tempest = book(3, 'The Tempest');
  const lear = book(4, 'King Lear');
  const macbeth = book(5, 'Macbeth');
  const othello = book(6, 'Othello');
  const henry = book(7, 'Henry V');
  const shelves = neighbourShelves(own, {
    cf: [hamlet, book(8, 'Tempest (adaptation)'), lear, own, macbeth],
    text: [tempest, hamlet, { ...lear, title: 'Lear' }, book(9, 'Romeo & Juliet'), othello, henry],
  }, 3);
  assert.deepEqual(shelves.cf, [hamlet, lear, macbeth]);
  assert.deepEqual(shelves.text, [tempest, othello, henry]);
});

test('subject_labels_clean_qualifiers_and_restore_proper_names', () => {
  assert.equal(subjectLabel('young lovers'), 'Young Lovers');
  assert.equal(subjectLabel('history of the city'), 'History of the City');
  assert.equal(subjectLabel('British and irish drama (dramatic works by one author)'), 'British and Irish drama');
  assert.equal(subjectLabel('british and irish drama'), 'British and Irish drama');
  assert.equal(subjectLabel('  nepali   poetry '), 'Nepali poetry');
  assert.equal(subjectLabel('Translations from english into french'), 'Translations from English into French');
  assert.equal(subjectLabel('Drama (stage) (early works (to 1800))'), 'Drama');
  assert.equal(subjectLabel('Poetry (early works) in translation'), 'Poetry (early works) in translation');
});

test('three_display_chips_merge_equivalent_labels_and_preserve_source_terms', () => {
  const source = [
    'British and irish drama (dramatic works by one author)', 'british and Irish drama',
    'Conflicto entre generaciones', 'Conflict of generations', 'Generational conflict',
    'Classical Literature', 'English history',
  ];
  const original = [...source];
  assert.deepEqual(displaySubjects(source), {
    tag: 'British and Irish drama', others: ['Generational conflict', 'Classical Literature'],
  });
  assert.deepEqual(source, original);
});

test('foreign_function_words_match_whole_words_and_leave_a_fallback', () => {
  const foreign = ['Histoire de la ville', 'Historia del mar', 'Liebe und Tod', 'Arts et métiers',
    'Historia y memoria', 'Vie des artistes', 'História dos livros', 'Storia della città'];
  assert.deepEqual(displaySubjects([...foreign, 'Entrepreneurs', 'Design', 'Youth']).others,
    ['Entrepreneurs', 'Design', 'Youth']);
  assert.deepEqual(displaySubjects(foreign).others, foreign.slice(0, 3));
  assert.deepEqual(displaySubjects([' ', '(qualifier)']).others, []);
});

test('pick_reason_names_the_book_and_preserves_the_complete_fragment', () => {
  assert.equal(pickLine('Similar to Middlemarch'), 'Similar to Middlemarch');
  assert.equal(pickLine('Often read with Emma'), 'Often read with Emma');
  assert.equal(pickLine('Because you rated Emma 4 stars'), 'You rated Emma 4 stars');
  assert.equal(pickLine('BBC reading list'), 'BBC reading list');
  assert.equal(pickLine('  Popular\nwith   readers '), 'Popular with readers');
  assert.equal(pickLine('   '), '');
  const long = `Often read with ${'A long title '.repeat(10)}(Volume II)`;
  assert.equal(pickLine(long), long);
});
