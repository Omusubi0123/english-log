import { isValidDate } from '../../shared/dates.js';

const fold =(text) => String(text ?? '').normalize('NFKC').toLowerCase();

/** Every whitespace-separated term must appear in at least one of the fields. */
export function matchesQuery(fields, query) {
  const haystack = fields.map(fold).join('\n');
  return fold(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => haystack.includes(term));
}

export function filterCorrections(corrections, { query, category }) {
  return corrections.filter(
    (item) =>
      (category === '' || item.category === category) &&
      matchesQuery([item.id, item.original, item.corrected, item.reason, item.category], query),
  );
}

/** `date` limits the result to phrases added on that day; '' means any day. */
export function filterPhrases(phrases, { query, category, status, date = '' }) {
  return phrases.filter(
    (item) =>
      (date === '' || item.dateAdded === date) &&
      (category === '' || item.category === category) &&
      (status === '' || item.status === status) &&
      matchesQuery([item.japanese, item.english, item.category, item.example], query),
  );
}

/** Map of 'YYYY-MM-DD' to the number of phrases added that day. */
export function countByDate(phrases) {
  const counts = new Map();
  for (const { dateAdded } of phrases) counts.set(dateAdded, (counts.get(dateAdded) ?? 0) + 1);
  return counts;
}

/** Reads the phrase page's URL parameters. An unusable date means "no date selected". */
export function parsePhraseRoute(params, latest) {
  if (params.mode === 'practice') return { mode: 'practice', date: '' };
  if (params.mode !== 'calendar') return { mode: 'list', date: '' };
  const isUsable = isValidDate(params.date) && params.date <= latest;
  return { mode: 'calendar', date: isUsable ? params.date : '' };
}

/** The inverse of parsePhraseRoute; default values are left out of the URL. */
export function phraseRouteParams({ mode, date = '' }) {
  if (mode === 'list') return {};
  return mode === 'calendar' && date !== '' ? { mode, date } : { mode };
}

export function phraseProgress(phrases) {
  const count = (status) => phrases.filter((item) => item.status === status).length;
  return { total: phrases.length, learned: count('learned'), later: count('later'), fresh: count('new') };
}

export function uniqueCategories(items) {
  return [...new Set(items.map((item) => item.category))].sort((a, b) => a.localeCompare(b, 'ja'));
}

/** Fisher-Yates; returns a new array. */
export function shuffled(items, random = Math.random) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}
