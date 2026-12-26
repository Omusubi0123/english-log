// Calendar dates are plain 'YYYY-MM-DD' strings. All arithmetic happens in UTC so
// that the machine's own time zone can never shift a day.

export const DEFAULT_TIME_ZONE = 'Asia/Singapore';

const DAY_MS = 86400000;

function toUtc(date) {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

function fromUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function isValidDate(value) {
  if (typeof value !== 'string' || !/^[2-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = toUtc(value);
  return Number.isFinite(ms) && fromUtc(ms) === value;
}

export function addDays(date, count) {
  return fromUtc(toUtc(date) + count * DAY_MS);
}

export function daysBetween(from, to) {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

/** 0 = Sunday ... 6 = Saturday */
export function weekdayOf(date) {
  return new Date(toUtc(date)).getUTCDay();
}

export function startOfWeek(date) {
  return addDays(date, -weekdayOf(date));
}

export function monthOf(date) {
  return date.slice(0, 7);
}

export function addMonths(month, count) {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + count, 1)).toISOString().slice(0, 7);
}

export function lastDayOfMonth(month) {
  return addDays(`${addMonths(month, 1)}-01`, -1);
}

/** Same day in another month, clamped to that month's length. */
export function shiftMonth(date, count) {
  const month = addMonths(monthOf(date), count);
  const candidate = `${month}-${date.slice(8)}`;
  const last = lastDayOfMonth(month);
  return candidate > last ? last : candidate;
}

export function resolveTimeZone(value) {
  if (typeof value !== 'string' || value === '') return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

export function todayInZone(timeZone = DEFAULT_TIME_ZONE, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const pick = (type) => parts.find((part) => part.type === type).value;
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}
