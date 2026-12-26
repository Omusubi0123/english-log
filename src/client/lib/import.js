import { isValidDate } from '../../shared/dates.js';

/**
 * Accepts one daily payload, an array of them, or an export file.
 * Only the outline is checked here; the server validates every field.
 */
export function parseImport(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('JSONとして読み取れません。カンマや引用符を確認してください。');
  }
  const isExport = data !== null && typeof data === 'object' && !Array.isArray(data) && Array.isArray(data.days);
  const days = isExport ? data.days : Array.isArray(data) ? data : [data];
  if (days.length === 0) throw new Error('取り込める日次データがありません。');

  const seen = new Set();
  days.forEach((day, index) => {
    if (day === null || typeof day !== 'object' || !isValidDate(day.date)) {
      throw new Error(`${index + 1}件目の date が正しくありません（YYYY-MM-DD形式の実在する日付が必要です）。`);
    }
    if (seen.has(day.date)) throw new Error(`${day.date} が2回以上含まれています。`);
    seen.add(day.date);
  });

  const statuses = (isExport && Array.isArray(data.phrases) ? data.phrases : [])
    .filter((phrase) => typeof phrase?.english === 'string' && ['learned', 'later'].includes(phrase.status))
    .map(({ english, status }) => ({ english, status }));

  return { days: [...days].sort((a, b) => (a.date < b.date ? -1 : 1)), statuses };
}
