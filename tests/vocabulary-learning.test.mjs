import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  accentOf,
  buildWordHeatmap,
  cardSides,
  createDeck,
  filterEntries,
  flipCard,
  heatmapTarget,
  keyAction,
  learningCounts,
  moveCard,
  PAGE_SIZE,
  paginate,
  reconcileDeck,
  saveVocabularyLearned,
} from '../src/client/lib/vocabulary-learning.js';
import { setVocabularyLearned, validateVocabularyLearnedPatch } from '../src/server/vocabulary-learning.js';
import { LocalD1 } from '../scripts/local-d1.mjs';

const word = (id, extra = {}) => ({
  id,
  english: `english ${id}`,
  japanese: `日本語 ${id}`,
  note: null,
  usageNote: null,
  date: '2026-12-01',
  learned: false,
  ...extra,
});
const ids = (entries) => entries.map((entry) => entry.id);

test('filters by both languages, both notes, date and check', () => {
  const entries = [
    word('a', { note: '会議で', learned: true }),
    word('b', { usageNote: 'formal', date: '2026-12-02' }),
    word('c', { japanese: '根拠' }),
  ];
  assert.deepEqual(ids(filterEntries(entries)), ['a', 'b', 'c']);
  assert.deepEqual(ids(filterEntries(entries, { query: '会議' })), ['a']);
  assert.deepEqual(ids(filterEntries(entries, { query: 'FORMAL' })), ['b']);
  assert.deepEqual(ids(filterEntries(entries, { query: '根拠' })), ['c']);
  assert.deepEqual(ids(filterEntries(entries, { date: '2026-12-02' })), ['b']);
  assert.deepEqual(ids(filterEntries(entries, { status: 'known' })), ['a']);
  assert.deepEqual(ids(filterEntries(entries, { status: 'unlearned' })), ['b', 'c']);
  assert.deepEqual(learningCounts(entries), { total: 3, known: 1, unlearned: 2 });
});

test('pages are clamped and report their range', () => {
  const items = Array.from({ length: PAGE_SIZE * 2 + 1 }, (_, index) => index);
  assert.ok(PAGE_SIZE >= 12 && PAGE_SIZE <= 16);
  assert.deepEqual(paginate(items, -1).items, items.slice(0, PAGE_SIZE));
  const last = paginate(items, 99);
  assert.deepEqual([last.page, last.pageCount, last.from, last.to], [2, 3, items.length, items.length]);
  assert.deepEqual(paginate([], 3), { page: 0, pageCount: 1, items: [], from: 0, to: 0, total: 0 });
});

test('the heatmap covers a year of whole weeks and counts words per day', () => {
  const model = buildWordHeatmap(
    [word('a'), word('b'), word('c', { date: '2026-11-30' }), word('old', { date: '2024-01-01' })],
    '2026-12-30',
  );
  assert.equal(model.to, '2026-12-30');
  assert.equal(model.from, '2025-12-31');
  assert.ok(model.weeks.every((week) => week.length === 7));
  const days = model.weeks.flat().filter(Boolean);
  assert.equal(days.length, 365);
  assert.equal(days.find((day) => day.date === '2026-12-01').count, 2);
  assert.ok(days.find((day) => day.date === '2026-12-01').level > 0);
  assert.equal(days.find((day) => day.date === '2026-12-02').level, 0);
  assert.deepEqual([model.total, model.activeDays], [3, 2]);
  assert.equal(model.months.reduce((sum, month) => sum + month.span, 0), model.weeks.length);
  assert.equal(buildWordHeatmap([word('a', { date: '2027-01-02' })], '2026-12-30').to, '2027-01-02');
  assert.equal(buildWordHeatmap([], ''), null);
});

test('heatmap arrows stay inside the range', () => {
  const range = { from: '2026-01-01', to: '2026-12-30' };
  assert.equal(heatmapTarget('2026-05-10', 'ArrowLeft', range), '2026-05-03');
  assert.equal(heatmapTarget('2026-05-10', 'ArrowDown', range), '2026-05-11');
  assert.equal(heatmapTarget('2026-12-30', 'ArrowRight', range), null);
  assert.equal(heatmapTarget('2026-05-10', 'a', range), null);
});

test('a date always has the same one of three accents', () => {
  assert.equal(accentOf('2026-12-01'), accentOf('2026-12-04'));
  assert.deepEqual(new Set(['2026-12-01', '2026-12-02', '2026-12-03'].map(accentOf)), new Set([0, 1, 2]));
});

test('the deck skips untranslated words, moves, flips and shuffles', () => {
  const entries = [word('a'), word('b', { english: '' }), word('c')];
  const deck = createDeck(entries);
  assert.deepEqual(deck, { ids: ['a', 'c'], position: 0, isFlipped: false });
  assert.equal(moveCard(deck, -1), deck);
  const flipped = flipCard(deck);
  assert.equal(flipped.isFlipped, true);
  assert.deepEqual(moveCard(flipped, 1), { ids: ['a', 'c'], position: 1, isFlipped: false });
  assert.deepEqual(createDeck(entries, { isShuffled: true, random: () => 0 }).ids, ['c', 'a']);
  assert.equal(flipCard(createDeck([])).isFlipped, false);
});

test('a reload keeps the order and the current card', () => {
  const deck = { ids: ['c', 'a', 'gone'], position: 1, isFlipped: true };
  const entries = [word('new'), word('a', { learned: true }), word('c')];
  // "a" no longer matches an "unlearned" filter, but stays in the running deck.
  const next = reconcileDeck(deck, entries, [entries[0], entries[2]]);
  assert.deepEqual(next, { ids: ['c', 'a', 'new'], position: 1, isFlipped: true });
  assert.deepEqual(reconcileDeck(deck, [], []), { ids: [], position: 0, isFlipped: false });
});

test('Japanese is asked first unless the direction is reversed', () => {
  assert.equal(cardSides(word('a'), 'ja-en').front.lang, 'ja');
  assert.equal(cardSides(word('a'), 'en-ja').front.text, 'english a');
});

test('keys are ignored in fields, with modifiers, and where a control handles them', () => {
  const list = { mode: 'list' };
  const cards = { mode: 'cards' };
  assert.equal(keyAction({ key: 'ArrowLeft' }, list), 'previous');
  assert.equal(keyAction({ key: 'ArrowRight' }, cards), 'next');
  assert.equal(keyAction({ key: 'ArrowRight' }, { mode: 'list', inField: true }), null);
  assert.equal(keyAction({ key: 'ArrowRight', metaKey: true }, list), null);
  assert.equal(keyAction({ key: 'ArrowRight', defaultPrevented: true }, list), null);
  assert.equal(keyAction({ key: ' ' }, list), null);
  assert.equal(keyAction({ key: ' ' }, cards), 'flip');
  assert.equal(keyAction({ key: 'Enter' }, { mode: 'cards', onControl: true }), null);
  assert.equal(keyAction({ key: 'l' }, cards), 'known');
  assert.equal(keyAction({ key: 'l' }, list), null);
});

test('saving sends one PATCH and checks the answer', async () => {
  const calls = [];
  const answer = (status, body) => async (url, options) => {
    calls.push([url, options]);
    return { ok: status < 400, json: async () => body };
  };
  const saved = await saveVocabularyLearned('1:2:0', true, answer(200, { entry: { id: '1:2:0', learned: true } }));
  assert.deepEqual(saved, { id: '1:2:0', learned: true });
  const [url, options] = calls[0];
  assert.equal(url, '/api/vocabulary/1%3A2%3A0');
  assert.deepEqual([options.method, options.credentials, options.body], ['PATCH', 'same-origin', '{"learned":true}']);

  const failure = (fetchImpl) => saveVocabularyLearned('x', true, fetchImpl);
  await assert.rejects(failure(answer(404, { error: { code: 'vocabulary_not_found' } })), { code: 'vocabulary_not_found' });
  await assert.rejects(failure(answer(200, {})), { code: 'unexpected_response' });
  await assert.rejects(failure(async () => Promise.reject(new Error('offline'))), { code: 'network' });
});

test('only a strict boolean is accepted', () => {
  assert.equal(validateVocabularyLearnedPatch({ learned: true }), true);
  assert.equal(validateVocabularyLearnedPatch({ learned: false }), false);
  for (const input of [null, [], {}, { learned: 1 }, { learned: 'true' }, { learned: true, id: 'a' }, { other: true }]) {
    assert.throws(() => validateVocabularyLearnedPatch(input), { status: 400, code: 'invalid_payload' });
  }
});

test('the check is stored for visible words only', async () => {
  const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'drizzle');
  const db = await new LocalD1().applyMigrations(folder);
  const insert = db.database.prepare(
    `INSERT INTO vocabulary (id, pair_key, english, japanese, posted_date, posted_at, created_at, hidden)
     VALUES (?, ?, 'e', 'j', '2026-12-01', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', ?)`,
  );
  insert.run('shown', 'k1', 0);
  insert.run('hidden', 'k2', 1);
  const stored = (id) => db.database.prepare('SELECT learned FROM vocabulary WHERE id = ?').get(id).learned;

  assert.equal(stored('shown'), 0);
  assert.deepEqual(await setVocabularyLearned(db, 'shown', true), { id: 'shown', learned: true });
  assert.equal(stored('shown'), 1);
  assert.deepEqual(await setVocabularyLearned(db, 'shown', false), { id: 'shown', learned: false });
  assert.equal(await setVocabularyLearned(db, 'hidden', true), null);
  assert.equal(stored('hidden'), 0);
  assert.equal(await setVocabularyLearned(db, 'missing', true), null);
});
