import { addDays, addMonths, lastDayOfMonth, monthOf, shiftMonth, startOfWeek, weekdayOf } from '../../shared/dates.js';
import { h, icon } from '../lib/dom.js';
import { formatDate, formatMonth, formatNumber, WEEKDAYS } from '../lib/format.js';

/** Default look: `byDate` holds journal days. */
const JOURNAL_DAYS = {
  describe(date, day) {
    if (!day) return `${formatDate(date)}、記録なし`;
    const partial = day.coverage === 'partial' ? '、一部のみ集計' : '';
    return `${formatDate(date)}、${formatNumber(day.wordCount)}語、訂正${day.correctionCount}件${partial}`;
  },
  mark: (day) => h('i', { class: day.coverage === 'partial' ? 'dot dot-partial' : 'dot' }),
  legend: () => [
    h('span', {}, h('i', { class: 'dot' }), '記録あり'),
    h('span', {}, h('i', { class: 'dot dot-partial' }), '一部のみ'),
  ],
};

/** `days` says how a date's `byDate` value is described, marked and explained. */
export function createCalendar({ onselect, days = JOURNAL_DAYS }) {
  const heading = h('h2', { 'aria-live': 'polite' });
  const previous = h('button', { type: 'button', class: 'icon-button', 'aria-label': '前の月', onclick: () => turn(-1) }, icon('left'));
  const next = h('button', { type: 'button', class: 'icon-button', 'aria-label': '次の月', onclick: () => turn(1) }, icon('right'));
  const body = h('tbody', {});
  const table = h(
    'table',
    { class: 'calendar', role: 'grid', 'aria-label': '日付を選択' },
    h('thead', {}, h('tr', {}, WEEKDAYS.map((name) => h('th', { scope: 'col', abbr: `${name}曜日` }, name)))),
    body,
  );
  const el = h(
    'section',
    { class: 'card calendar-card' },
    h('div', { class: 'card-header' }, heading, h('div', { class: 'button-row' }, previous, next)),
    table,
    h('p', { class: 'legend' }, days.legend()),
  );

  let state = { byDate: new Map(), today: '', latest: '', selected: '' };
  let month = '';
  let cursor = '';

  function render(focus = false) {
    heading.textContent = formatMonth(month);
    next.disabled = month >= monthOf(state.latest);
    const last = lastDayOfMonth(month);
    const rows = [];
    for (let week = startOfWeek(`${month}-01`); week <= last; week = addDays(week, 7)) {
      rows.push(h('tr', {}, WEEKDAYS.map((_, index) => cell(addDays(week, index)))));
    }
    body.replaceChildren(...rows);
    if (focus) body.querySelector('[tabindex="0"]')?.focus();
  }

  function cell(date) {
    if (monthOf(date) !== month) return h('td', { role: 'gridcell' });
    const day = state.byDate.get(date);
    const isSelected = date === state.selected;
    return h(
      'td',
      { role: 'gridcell', 'aria-selected': String(isSelected) },
      h(
        'button',
        {
          type: 'button',
          class: 'calendar-day',
          disabled: date > state.latest,
          tabindex: date === cursor ? '0' : '-1',
          'aria-label': days.describe(date, day),
          'aria-current': date === state.today ? 'date' : null,
          dataset: { date },
          onclick: () => onselect(date),
        },
        Number(date.slice(8)),
        day && days.mark(day),
      ),
    );
  }

  function turn(count) {
    month = addMonths(month, count);
    const first = `${month}-01`;
    cursor = monthOf(state.selected) === month ? state.selected : first;
    render();
  }

  table.addEventListener('keydown', (event) => {
    const { date } = event.target.dataset;
    if (!date || event.altKey || event.ctrlKey || event.metaKey) return;
    const moves = {
      ArrowLeft: () => addDays(date, -1),
      ArrowRight: () => addDays(date, 1),
      ArrowUp: () => addDays(date, -7),
      ArrowDown: () => addDays(date, 7),
      Home: () => startOfWeek(date),
      End: () => addDays(date, 6 - weekdayOf(date)),
      PageUp: () => shiftMonth(date, -1),
      PageDown: () => shiftMonth(date, 1),
    };
    if (!moves[event.key]) return;
    event.preventDefault();
    const target = moves[event.key]();
    cursor = target > state.latest ? state.latest : target;
    month = monthOf(cursor);
    render(true);
  });

  /** New marks only: the month on screen stays, even if it is not the selected one. */
  function refresh(nextState) {
    const hadFocus = body.contains(document.activeElement);
    state = nextState;
    render(hadFocus);
  }

  return {
    el,
    refresh,
    /** Shows the selected date's month. Without a selection it stays put, or starts at `initial`. */
    update(nextState) {
      cursor = nextState.selected || cursor || nextState.initial;
      month = monthOf(cursor);
      refresh(nextState);
    },
  };
}
