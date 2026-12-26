import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  countByDate,
  filterCorrections,
  filterPhrases,
  parsePhraseRoute,
  phraseProgress,
  phraseRouteParams,
  shuffled,
} from '../src/client/lib/deck.js';
import { diffWords } from '../src/client/lib/diff.js';
import { parseImport } from '../src/client/lib/import.js';
import {
  axisTicks,
  categoryRanking,
  correctionRate,
  dailySeries,
  heatScale,
  periodRange,
  recurringTopics,
  totals,
} from '../src/client/lib/stats.js';
import { addDays, addMonths, isValidDate, lastDayOfMonth, resolveTimeZone, shiftMonth, startOfWeek, todayInZone } from '../src/shared/dates.js';

const day = (date, values = {}) => ({
  date,
  wordCount: 0,
  reviewedMessages: 0,
  correctedMessages: 0,
  correctionCount: 0,
  coverage: 'complete',
  categories: [],
  ...values,
});

test('dates: only real calendar dates are valid', () => {
  assert.equal(isValidDate('2024-02-29'), true);
  for (const value of ['2025-02-29', '2025-13-01', '2025-1-1', '20250101', '', null, undefined, 20250101]) {
    assert.equal(isValidDate(value), false, String(value));
  }
});

test('dates: arithmetic crosses months, years and leap days', () => {
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(addDays('2025-01-01', -1), '2024-12-31');
  assert.equal(addMonths('2025-12', 1), '2026-01');
  assert.equal(lastDayOfMonth('2025-02'), '2025-02-28');
  assert.equal(shiftMonth('2025-03-31', -1), '2025-02-28');
  assert.equal(startOfWeek('2025-01-15'), '2025-01-12');
});

test('dates: today follows the configured zone and falls back to Singapore', () => {
  const now = new Date('2025-01-15T16:30:00Z');
  assert.equal(todayInZone('Asia/Singapore', now), '2025-01-16');
  assert.equal(todayInZone('UTC', now), '2025-01-15');
  assert.equal(resolveTimeZone('Not/AZone'), 'Asia/Singapore');
  assert.equal(resolveTimeZone(undefined), 'Asia/Singapore');
  assert.equal(resolveTimeZone('Asia/Tokyo'), 'Asia/Tokyo');
});

test('diff: marks an inserted word and leaves the rest neutral', () => {
  const segments = diffWords('I opened issue.', 'I opened an issue.');
  assert.deepEqual(
    segments.filter(({ type }) => type !== 'equal').map(({ type, text }) => [type, text.trim()]),
    [['insert', 'an']],
  );
});

test('diff: neighbouring replacements are grouped', () => {
  assert.deepEqual(diffWords('I am go home', 'I was going home'), [
    { type: 'equal', text: 'I ' },
    { type: 'delete', text: 'am go' },
    { type: 'insert', text: 'was going' },
    { type: 'equal', text: ' home' },
  ]);
});

test('diff: segments always rebuild both sentences', () => {
  const pairs = [
    ['Could you tell me what is the difference?', 'Could you tell me what the difference is?'],
    ["It don't works", "It doesn't work."],
    ['', 'New text'],
    ['Old text', ''],
    ['same', 'same'],
    ['a  b\nc', 'a b\nc d'],
    ['caf\u00e9 is open <b>now</b>', 'The caf\u00e9 is open now'],
  ];
  for (const [original, corrected] of pairs) {
    const segments = diffWords(original, corrected);
    const join = (skip) => segments.filter(({ type }) => type !== skip).map(({ text }) => text).join('');
    assert.equal(join('insert'), original);
    assert.equal(join('delete'), corrected);
  }
});

test('stats: no reviewed messages is "no data", not zero', () => {
  assert.equal(correctionRate(0, 0), null);
  assert.equal(correctionRate(0, 5), 0);
  assert.equal(totals([]).rate, null);
});

test('stats: totals use message counts, not an average of daily rates', () => {
  const result = totals([
    day('2025-01-01', { wordCount: 10, reviewedMessages: 1, correctedMessages: 1, correctionCount: 3 }),
    day('2025-01-02', { wordCount: 90, reviewedMessages: 9, correctedMessages: 0, coverage: 'partial' }),
  ]);
  assert.equal(result.wordCount, 100);
  assert.equal(result.rate, 0.1);
  assert.equal(result.correctionCount, 3);
  assert.equal(result.partialDays, 1);
});

test('stats: a series keeps missing days separate from zero days', () => {
  const zero = day('2025-01-02');
  assert.deepEqual(dailySeries([zero], { from: '2025-01-01', to: '2025-01-03' }), [
    { date: '2025-01-01', day: null },
    { date: '2025-01-02', day: zero },
    { date: '2025-01-03', day: null },
  ]);
});

test('stats: period ranges', () => {
  const days = [day('2024-11-05'), day('2025-01-10')];
  assert.deepEqual(periodRange('week', '2025-01-15', days), { from: '2025-01-09', to: '2025-01-15' });
  assert.deepEqual(periodRange('month', '2025-01-15', days), { from: '2024-12-17', to: '2025-01-15' });
  assert.deepEqual(periodRange('all', '2025-01-15', days), { from: '2024-11-05', to: '2025-01-15' });
  assert.deepEqual(periodRange('all', '2025-01-15', []), { from: '2025-01-15', to: '2025-01-15' });
});

test('stats: category ranking shares and recurring topics', () => {
  const days = [
    day('2024-10-01', { categories: [{ category: 'A', count: 5 }] }),
    day('2025-01-10', { categories: [{ category: 'A', count: 1 }] }),
    day('2025-01-15', { categories: [{ category: 'A', count: 1 }, { category: 'B', count: 1 }] }),
  ];
  assert.deepEqual(categoryRanking(days), [
    { category: 'A', count: 7, share: 7 / 8 },
    { category: 'B', count: 1, share: 1 / 8 },
  ]);
  assert.deepEqual(categoryRanking([]), []);
  assert.deepEqual(recurringTopics(days, '2025-01-15'), [
    { category: 'A', count: 1, recentDays: 2, recentCount: 2 },
    { category: 'B', count: 1, recentDays: 1, recentCount: 1 },
  ]);
  assert.deepEqual(recurringTopics(days, '2025-01-14'), []);
});

test('stats: heat levels cover all values and zero stays level 0', () => {
  const scale = heatScale([0, 10, 20, 30, 40]);
  assert.deepEqual([0, 10, 20, 30, 40].map(scale.level), [0, 1, 2, 3, 4]);
  assert.deepEqual(scale.ranges.map(({ from, to }) => [from, to]), [[1, 10], [11, 20], [21, 30], [31, 40]]);
  assert.deepEqual(heatScale([7]).ranges, [{ level: 1, from: 1, to: 7 }]);
  assert.deepEqual(heatScale([]).ranges, []);
});

test('stats: axis ticks start at zero and cover the maximum', () => {
  for (const max of [1, 3, 7, 99, 100, 101, 4321]) {
    const ticks = axisTicks(max);
    assert.equal(ticks[0], 0);
    assert.ok(ticks.at(-1) >= max);
    assert.ok(ticks.length <= 6, `${max}: ${ticks}`);
  }
  assert.deepEqual(axisTicks(0), [0, 1]);
});

test('filters: search terms, category and status combine', () => {
  const corrections = [
    { id: 'a-1', original: 'I go', corrected: 'I went', reason: '過去形です', category: '時制' },
    { id: 'a-2', original: 'a the', corrected: 'the', reason: '重複', category: '冠詞' },
  ];
  assert.equal(filterCorrections(corrections, { query: 'WENT 過去', category: '' }).length, 1);
  assert.equal(filterCorrections(corrections, { query: 'went', category: '冠詞' }).length, 0);
  assert.equal(filterCorrections(corrections, { query: '  ', category: '' }).length, 2);

  const phrases = [
    { japanese: '確認', english: 'Check', category: 'X', example: null, status: 'learned' },
    { japanese: '依頼', english: 'Ask', category: 'X', example: 'Ask me', status: 'new' },
  ];
  assert.equal(filterPhrases(phrases, { query: '', category: 'X', status: 'new' }).length, 1);
  assert.deepEqual(phraseProgress(phrases), { total: 2, learned: 1, later: 0, fresh: 1 });
});

// Synthetic, newest first like the API.
const datedPhrases = [
  { id: 'd', japanese: '依頼', english: 'Ask', category: 'X', example: null, status: 'new', dateAdded: '2025-03-01' },
  { id: 'c', japanese: '確認', english: 'Check', category: 'X', example: null, status: 'learned', dateAdded: '2025-02-28' },
  { id: 'b', japanese: '議論', english: 'Discuss', category: 'Y', example: null, status: 'new', dateAdded: '2025-02-28' },
  { id: 'a', japanese: '再開', english: 'Resume', category: 'Y', example: null, status: 'later', dateAdded: '2024-02-28' },
];
const anyPhrase = { query: '', category: '', status: '' };

test('phrases by date: only the chosen day, combined with the other filters', () => {
  const ids = (filter) => filterPhrases(datedPhrases, { ...anyPhrase, ...filter }).map(({ id }) => id);
  assert.deepEqual(ids({}), ['d', 'c', 'b', 'a']);
  assert.deepEqual(ids({ date: '' }), ['d', 'c', 'b', 'a']);
  assert.deepEqual(ids({ date: '2025-02-28' }), ['c', 'b']);
  assert.deepEqual(ids({ date: '2025-02-28', status: 'new' }), ['b']);
  assert.deepEqual(ids({ date: '2025-02-28', category: 'X', query: 'check' }), ['c']);
  assert.deepEqual(ids({ date: '2025-02-28', query: 'ask' }), []);
  assert.deepEqual(ids({ date: '2025-02-27' }), []);
});

test('phrases by date: each count equals the list shown for that date', () => {
  assert.deepEqual([...countByDate(datedPhrases)], [['2025-03-01', 1], ['2025-02-28', 2], ['2024-02-28', 1]]);
  assert.equal(countByDate([]).size, 0);
  for (const filter of [anyPhrase, { ...anyPhrase, status: 'new' }, { ...anyPhrase, category: 'Y' }]) {
    for (const [date, count] of countByDate(filterPhrases(datedPhrases, filter))) {
      assert.equal(filterPhrases(datedPhrases, { ...filter, date }).length, count, date);
    }
  }
});

test('phrase routes: mode and date survive a round trip through the URL', () => {
  const latest = '2025-03-01';
  const routes = [
    [{ mode: 'list', date: '' }, ''],
    [{ mode: 'practice', date: '' }, 'mode=practice'],
    [{ mode: 'calendar', date: '' }, 'mode=calendar'],
    [{ mode: 'calendar', date: '2025-02-28' }, 'mode=calendar&date=2025-02-28'],
    [{ mode: 'calendar', date: latest }, 'mode=calendar&date=2025-03-01'],
  ];
  for (const [route, query] of routes) {
    assert.equal(new URLSearchParams(phraseRouteParams(route)).toString(), query);
    assert.deepEqual(parsePhraseRoute(Object.fromEntries(new URLSearchParams(query)), latest), route);
  }
});

test('phrase routes: unusable values fall back safely', () => {
  const latest = '2025-03-01';
  for (const date of [undefined, '', 'today', '2025-02-30', '2025-3-1', '2025-03-02']) {
    assert.deepEqual(parsePhraseRoute({ mode: 'calendar', date }, latest), { mode: 'calendar', date: '' }, String(date));
  }
  // A date never limits the list or the practice deck.
  assert.deepEqual(parsePhraseRoute({ mode: 'other', date: latest }, latest), { mode: 'list', date: '' });
  assert.deepEqual(parsePhraseRoute({ date: latest }, latest), { mode: 'list', date: '' });
  assert.deepEqual(parsePhraseRoute({ mode: 'practice', date: latest }, latest), { mode: 'practice', date: '' });
});

test('shuffle keeps every card and does not change its input', () => {
  const items = [1, 2, 3, 4, 5];
  const result = shuffled(items, () => 0);
  assert.notDeepEqual(result, items);
  assert.deepEqual([...result].sort(), items);
  assert.deepEqual(items, [1, 2, 3, 4, 5]);
});

test('import: accepts a day, an array and an export file', () => {
  assert.equal(parseImport('{"date":"2025-01-01"}').days.length, 1);
  assert.deepEqual(
    parseImport('[{"date":"2025-01-02"},{"date":"2025-01-01"}]').days.map(({ date }) => date),
    ['2025-01-01', '2025-01-02'],
  );
  const exported = parseImport(
    JSON.stringify({
      days: [{ date: '2025-01-01' }],
      phrases: [{ english: 'A', status: 'learned' }, { english: 'B', status: 'new' }],
    }),
  );
  assert.deepEqual(exported.statuses, [{ english: 'A', status: 'learned' }]);
});

test('import: refuses unusable input', () => {
  for (const text of ['', '{', 'null', '[]', '{"date":"2025-02-30"}', '[{"date":"2025-01-01"},{"date":"2025-01-01"}]']) {
    assert.throws(() => parseImport(text), Error, text);
  }
});
