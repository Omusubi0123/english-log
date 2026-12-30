const fold = (text) => text.normalize('NFKC').toLowerCase().trim();

/** Keeps the order given by the server (newest first). Searches both languages and the notes. */
export function filterVocabulary(entries, { query = '', date = '' } = {}) {
  const needle = fold(query);
  return entries.filter(
    (entry) =>
      (date === '' || entry.date === date) &&
      (needle === '' ||
        [entry.english, entry.japanese, entry.note, entry.usageNote].some((text) => fold(text ?? '').includes(needle))),
  );
}

/** [date, count] pairs, newest first. */
export function vocabularyDates(entries) {
  const counts = new Map();
  for (const { date } of entries) counts.set(date, (counts.get(date) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => (a < b ? 1 : -1));
}

/** Consecutive entries of one date become one group. */
export function groupByDate(entries) {
  const groups = [];
  for (const entry of entries) {
    if (groups.at(-1)?.date !== entry.date) groups.push({ date: entry.date, entries: [] });
    groups.at(-1).entries.push(entry);
  }
  return groups;
}
