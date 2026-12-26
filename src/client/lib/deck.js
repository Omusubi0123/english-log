const fold = (text) => String(text ?? '').normalize('NFKC').toLowerCase();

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

export function filterPhrases(phrases, { query, category, status }) {
  return phrases.filter(
    (item) =>
      (category === '' || item.category === category) &&
      (status === '' || item.status === status) &&
      matchesQuery([item.japanese, item.english, item.category, item.example], query),
  );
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
