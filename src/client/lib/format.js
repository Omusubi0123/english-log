import { weekdayOf } from '../../shared/dates.js';

const numberFormat = new Intl.NumberFormat('ja-JP');

export const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
export const NO_VALUE = '—';

export function formatNumber(value) {
  return numberFormat.format(value);
}

export function formatPercent(rate) {
  return rate === null ? NO_VALUE : `${Math.round(rate * 1000) / 10}%`;
}

export function formatMonth(month) {
  const [year, number] = month.split('-').map(Number);
  return `${year}年${number}月`;
}

export function formatDate(date, { year = true } = {}) {
  const [y, m, d] = date.split('-').map(Number);
  return `${year ? `${y}年` : ''}${m}月${d}日（${WEEKDAYS[weekdayOf(date)]}）`;
}

export function formatShortDate(date, { year = false } = {}) {
  const [y, m, d] = date.split('-').map(Number);
  return year ? `${y}/${m}/${d}` : `${m}/${d}`;
}

export function formatTimestamp(iso, timeZone) {
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone,
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}
