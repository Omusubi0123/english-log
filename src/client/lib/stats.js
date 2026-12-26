import { addDays, daysBetween } from '../../shared/dates.js';

/** null means "nothing was reviewed", which is different from a rate of zero. */
export function correctionRate(corrected, reviewed) {
  return reviewed > 0 ? corrected / reviewed : null;
}

export function totals(days) {
  const sum = (key) => days.reduce((total, day) => total + day[key], 0);
  const reviewed = sum('reviewedMessages');
  const corrected = sum('correctedMessages');
  return {
    recordedDays: days.length,
    partialDays: days.filter((day) => day.coverage === 'partial').length,
    wordCount: sum('wordCount'),
    reviewedMessages: reviewed,
    correctedMessages: corrected,
    correctionCount: sum('correctionCount'),
    rate: correctionRate(corrected, reviewed),
  };
}

export function periodRange(period, today, days) {
  const latest = days.at(-1)?.date;
  const to = latest && latest > today ? latest : today;
  if (period === 'week') return { from: addDays(to, -6), to };
  if (period === 'month') return { from: addDays(to, -29), to };
  const first = days[0]?.date;
  return { from: first && first < to ? first : to, to };
}

export function daysInRange(days, { from, to }) {
  return days.filter((day) => day.date >= from && day.date <= to);
}

/** One entry per calendar day; `day` is null when nothing was recorded. */
export function dailySeries(days, { from, to }) {
  const byDate = new Map(days.map((day) => [day.date, day]));
  return Array.from({ length: daysBetween(from, to) + 1 }, (_, index) => {
    const date = addDays(from, index);
    return { date, day: byDate.get(date) ?? null };
  });
}

export function categoryRanking(days) {
  const counts = new Map();
  for (const day of days) {
    for (const { category, count } of day.categories) counts.set(category, (counts.get(category) ?? 0) + count);
  }
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  return [...counts]
    .map(([category, count]) => ({ category, count, share: count / total }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category, 'ja'));
}

/** Today's topics together with how often each came up in the preceding window. */
export function recurringTopics(days, date, windowDays = 30) {
  const day = days.find((item) => item.date === date);
  if (!day) return [];
  const recent = daysInRange(days, { from: addDays(date, 1 - windowDays), to: date });
  return day.categories
    .map(({ category, count }) => {
      const matches = recent.flatMap((item) => item.categories.filter((entry) => entry.category === category));
      return {
        category,
        count,
        recentDays: matches.length,
        recentCount: matches.reduce((sum, entry) => sum + entry.count, 0),
      };
    })
    .sort((a, b) => b.count - a.count || b.recentCount - a.recentCount);
}

/** Quartile-based levels, computed only from days that have at least one word. */
export function heatScale(values) {
  const sorted = values.filter((value) => value > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return { level: (value) => (value > 0 ? 1 : 0), ranges: [] };
  const quantile = (share) => sorted[Math.floor((sorted.length - 1) * share)];
  const limits = [quantile(0.25), quantile(0.5), quantile(0.75), sorted.at(-1)];
  const ranges = [];
  let lower = 1;
  limits.forEach((upper, index) => {
    if (upper >= lower) ranges.push({ level: index + 1, from: lower, to: upper });
    lower = Math.max(lower, upper + 1);
  });
  return {
    level: (value) => (value > 0 ? (ranges.find((range) => value <= range.to)?.level ?? 4) : 0),
    ranges,
  };
}

/** Round, evenly spaced axis ticks from 0 that cover `max`. */
export function axisTicks(max, steps = 4) {
  if (max <= 0) return [0, 1];
  const rough = max / steps;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const factor = [1, 2, 5, 10].find((value) => value * magnitude >= rough);
  const step = Math.max(1, factor * magnitude);
  const count = Math.ceil(max / step);
  return Array.from({ length: count + 1 }, (_, index) => index * step);
}
