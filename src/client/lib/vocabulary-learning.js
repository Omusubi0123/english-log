// State and calculations of the word book, free of the DOM, plus the one request that
// saves the "known" check.

import { addDays, daysBetween, monthOf, startOfWeek } from '../../shared/dates.js';
import { matchesQuery, shuffled } from './deck.js';
import { heatScale } from './stats.js';
import { ApiError } from './store.js';

export const PAGE_SIZE = 12;

/** `status` is '' (all), 'known' or 'unlearned'. Keeps the order given by the server. */
export function filterEntries(entries, { query = '', date = '', status = '' } = {}) {
  return entries.filter(
    (entry) =>
      (date === '' || entry.date === date) &&
      (status === '' || (status === 'known') === Boolean(entry.learned)) &&
      matchesQuery([entry.english, entry.japanese, entry.note, entry.usageNote], query),
  );
}

/** `page` counts from 0 and is clamped, so a list that shrank still shows its last page. */
export function paginate(items, page, size = PAGE_SIZE) {
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(0, page), pageCount - 1);
  const slice = items.slice(current * size, (current + 1) * size);
  return {
    page: current,
    pageCount,
    items: slice,
    from: slice.length > 0 ? current * size + 1 : 0,
    to: current * size + slice.length,
    total: items.length,
  };
}

export function learningCounts(entries) {
  const known = entries.filter((entry) => entry.learned).length;
  return { total: entries.length, known, unlearned: entries.length - known };
}

/** Map of 'YYYY-MM-DD' to the number of words posted that day. */
export function wordsByDate(entries) {
  const counts = new Map();
  for (const { date } of entries) counts.set(date, (counts.get(date) ?? 0) + 1);
  return counts;
}

/** One of three colours, the same for every word of a date. */
export function accentOf(date) {
  return Math.abs(daysBetween('2000-01-01', date)) % 3;
}

/**
 * A year of weeks (Sunday first) ending today, or at the newest word if that is later.
 * Days outside the range are null.
 */
export function buildWordHeatmap(entries, today = '') {
  const counts = wordsByDate(entries);
  const to = [...counts.keys()].reduce((latest, date) => (date > latest ? date : latest), today);
  if (to === '') return null;
  const from = addDays(to, -364);
  const start = startOfWeek(from);
  const inRange = [...counts].filter(([date]) => date >= from && date <= to);
  const scale = heatScale(inRange.map(([, count]) => count));

  const weeks = Array.from({ length: Math.floor(daysBetween(start, to) / 7) + 1 }, (_, week) =>
    Array.from({ length: 7 }, (_, weekday) => {
      const date = addDays(start, week * 7 + weekday);
      if (date < from || date > to) return null;
      const count = counts.get(date) ?? 0;
      return { date, count, level: scale.level(count) };
    }),
  );
  const months = [];
  for (const week of weeks) {
    const month = monthOf(week.find(Boolean).date);
    if (months.at(-1)?.month === month) months.at(-1).span += 1;
    else months.push({ month, span: 1 });
  }
  return {
    from,
    to,
    weeks,
    months,
    ranges: scale.ranges,
    total: inRange.reduce((sum, [, count]) => sum + count, 0),
    activeDays: inRange.length,
  };
}

/** Where an arrow key moves within the heatmap, or null if it cannot move there. */
export function heatmapTarget(date, key, { from, to }) {
  const target = {
    ArrowLeft: addDays(date, -7),
    ArrowRight: addDays(date, 7),
    ArrowUp: addDays(date, -1),
    ArrowDown: addDays(date, 1),
    Home: from,
    End: to,
  }[key];
  return target && target >= from && target <= to ? target : null;
}

/** A card needs both languages; rows still waiting for a translation are left out. */
export function isPracticable(entry) {
  return Boolean(entry.english) && Boolean(entry.japanese);
}

export const SOURCE_LABELS = { en: '英→日', ja: '日→英', both: '両方', unknown: '未確認' };

// Marks the second card of a word looked up both ways. Ids never contain this character.
const SECOND_CARD = '|2';

/**
 * The cards of one word. `direction` is 'original' (as looked up), 'ja-en' or 'en-ja'. A word
 * looked up both ways has two cards in 'original'; an unknown one is asked in Japanese first.
 */
function cardKeys(entry, direction) {
  return direction === 'original' && entry.sourceLanguage === 'both' ? [entry.id, entry.id + SECOND_CARD] : [entry.id];
}

export const cardEntryId = (key) => key.split('|')[0];

export function cardDirection(key, entry, direction) {
  if (direction !== 'original') return direction;
  if (entry.sourceLanguage === 'both') return key.endsWith(SECOND_CARD) ? 'ja-en' : 'en-ja';
  return entry.sourceLanguage === 'en' ? 'en-ja' : 'ja-en';
}

const keysOf = (entries, direction) => entries.filter(isPracticable).flatMap((entry) => cardKeys(entry, direction));

export function createDeck(entries, { isShuffled = false, random = Math.random, direction = 'original' } = {}) {
  const ids = keysOf(entries, direction);
  return { ids: isShuffled ? shuffled(ids, random) : ids, position: 0, isFlipped: false };
}

/** The same words in the same order under another direction, staying on the current word. */
export function redirectDeck(deck, entries, direction) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const words = [...new Set(deck.ids.map(cardEntryId))].map((id) => byId.get(id)).filter(Boolean);
  const ids = keysOf(words, direction);
  const current = deck.ids[deck.position];
  const position = current === undefined ? 0 : Math.max(0, ids.indexOf(cardEntryId(current)));
  return { ids, position, isFlipped: false };
}

/**
 * After a reload: the order and the current card are kept, removed words are dropped and
 * new matches go to the end. A word stays even if its check no longer matches the filter.
 */
export function reconcileDeck(deck, entries, matches, direction = 'original') {
  const existing = new Set(keysOf(entries, direction));
  const kept = deck.ids.filter((id) => existing.has(id));
  const seen = new Set(kept);
  const added = keysOf(matches, direction).filter((id) => !seen.has(id));
  const ids = [...kept, ...added];
  const currentId = deck.ids[deck.position];
  const found = ids.indexOf(currentId);
  const position = found >= 0 ? found : Math.max(0, Math.min(deck.position, ids.length - 1));
  return { ids, position, isFlipped: found >= 0 && deck.isFlipped };
}

export function moveCard(deck, step) {
  const position = deck.position + step;
  if (position < 0 || position >= deck.ids.length) return deck;
  return { ...deck, position, isFlipped: false };
}

export function flipCard(deck) {
  return deck.ids.length > 0 ? { ...deck, isFlipped: !deck.isFlipped } : deck;
}

/** `direction` is 'ja-en' (default) or 'en-ja'. */
export function cardSides(entry, direction) {
  const english = { name: 'english', lang: 'en', text: entry.english };
  const japanese = { name: 'japanese', lang: 'ja', text: entry.japanese };
  return direction === 'en-ja' ? { front: english, back: japanese } : { front: japanese, back: english };
}

/**
 * The action a key stands for, or null. The flags describe where the key was pressed:
 * `inField` a form control, `onControl` a button or link (which handles Space and Enter
 * itself).
 */
export function keyAction(event, { mode, inField = false, onControl = false }) {
  if (event.defaultPrevented || event.isComposing || event.repeat) return null;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || inField) return null;
  if (event.key === 'ArrowLeft') return 'previous';
  if (event.key === 'ArrowRight') return 'next';
  if (mode !== 'cards') return null;
  if (event.key === ' ' || event.key === 'Enter') return onControl ? null : 'flip';
  return { l: 'known', p: 'unlearned', s: 'shuffle' }[event.key.toLowerCase()] ?? null;
}

export async function saveVocabularyLearned(id, learned, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(`/api/vocabulary/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ learned }),
    });
  } catch {
    throw new ApiError('network');
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new ApiError('unexpected_response');
  }
  if (!response.ok) throw new ApiError(data?.error?.code ?? 'unknown', data?.error?.details);
  if (data?.entry?.id !== id || typeof data.entry.learned !== 'boolean') throw new ApiError('unexpected_response');
  return data.entry;
}
