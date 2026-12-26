import { addDays, daysBetween, monthOf, startOfWeek } from '../../shared/dates.js';
import { h } from '../lib/dom.js';
import { formatDate, formatNumber, WEEKDAYS } from '../lib/format.js';
import { daysInRange, heatScale, totals } from '../lib/stats.js';
import { selectField } from './common.js';

const RECENT = 'recent';

export function createHeatmap({ onselect }) {
  const controls = h('div', {});
  const scroll = h('div', { class: 'heatmap-scroll' });
  const readout = h('p', { class: 'heatmap-readout' });
  const legend = h('p', { class: 'legend' });
  const el = h(
    'section',
    { class: 'card heatmap-card', 'aria-labelledby': 'heatmap-title' },
    h('div', { class: 'card-header' }, h('h2', { id: 'heatmap-title' }, '書いた英語の語数'), controls),
    scroll,
    h('div', { class: 'heatmap-footer' }, readout, legend),
  );

  let state = { days: [], byDate: new Map(), latest: '', selected: '' };
  let period = RECENT;
  let summary = '';
  let needsScroll = true;

  function range() {
    if (period === RECENT) return { from: startOfWeek(addDays(state.latest, -364)), to: state.latest };
    const end = `${period}-12-31`;
    return { from: `${period}-01-01`, to: end < state.latest ? end : state.latest };
  }

  function describe(date) {
    const day = state.byDate.get(date);
    if (!day) return `${formatDate(date)}: 記録なし`;
    return `${formatDate(date)}: ${formatNumber(day.wordCount)}語${day.coverage === 'partial' ? '（一部のみ集計）' : ''}`;
  }

  function renderControls() {
    const years = [...new Set(state.days.map((day) => day.date.slice(0, 4)))].reverse();
    controls.replaceChildren(
      selectField({
        label: '表示する期間',
        value: period,
        options: [[RECENT, '直近1年'], ...years.map((year) => [year, `${year}年`])],
        onchange: (value) => {
          period = value;
          needsScroll = true;
          renderGrid();
        },
      }),
    );
  }

  function renderGrid(focusDate = '') {
    const { from, to } = range();
    const start = startOfWeek(from);
    const weekCount = Math.floor(daysBetween(start, to) / 7) + 1;
    const visible = daysInRange(state.days, { from, to });
    const scale = heatScale(visible.map((day) => day.wordCount));
    const cursor = [focusDate, state.selected].find((date) => date && date >= from && date <= to) ?? to;

    const months = [];
    for (let week = 0; week < weekCount; week += 1) {
      const first = addDays(start, week * 7);
      const month = monthOf(first < from ? from : first);
      if (months.at(-1)?.month === month) months.at(-1).span += 1;
      else months.push({ month, span: 1 });
    }

    const cell = (date) => {
      if (date < from || date > to) return h('td', { class: 'heat-blank' });
      const day = state.byDate.get(date);
      return h('td', {
        class: `heat ${day ? `heat-${scale.level(day.wordCount)}` : 'heat-none'}`,
        role: 'gridcell',
        tabindex: date === cursor ? '0' : '-1',
        'aria-label': describe(date),
        'aria-selected': String(date === state.selected),
        dataset: { date },
      });
    };

    const table = h(
      'table',
      { class: 'heatmap', role: 'grid', 'aria-label': '日ごとの英語の語数。矢印キーで移動し、Enterで日付を選択' },
      h(
        'thead',
        { 'aria-hidden': 'true' },
        h(
          'tr',
          {},
          h('td', { class: 'heat-weekday' }),
          months.map(({ month, span }) => h('td', { class: 'heat-month', colspan: span }, span > 1 ? `${Number(month.slice(5))}月` : '')),
        ),
      ),
      h(
        'tbody',
        {},
        WEEKDAYS.map((name, weekday) =>
          h(
            'tr',
            {},
            h('th', { class: 'heat-weekday', scope: 'row', abbr: `${name}曜日` }, weekday % 2 === 1 ? name : ''),
            Array.from({ length: weekCount }, (_, week) => cell(addDays(start, week * 7 + weekday))),
          ),
        ),
      ),
    );
    const left = scroll.scrollLeft;
    scroll.replaceChildren(table);
    scroll.scrollLeft = left;

    const total = totals(visible);
    summary =
      visible.length > 0
        ? `合計 ${formatNumber(total.wordCount)}語 / 記録 ${total.recordedDays}日${total.partialDays ? `（うち一部のみ ${total.partialDays}日）` : ''}`
        : 'この期間の記録はありません';
    readout.textContent = summary;
    renderLegend(scale.ranges);

    if (focusDate) table.querySelector('[tabindex="0"]')?.focus();
    if (needsScroll) {
      needsScroll = false;
      requestAnimationFrame(() => {
        scroll.scrollLeft = scroll.scrollWidth;
      });
    }
  }

  function renderLegend(ranges) {
    const item = (className, text) => h('span', {}, h('i', { class: `heat ${className}` }), text);
    legend.replaceChildren(
      item('heat-none', '記録なし'),
      item('heat-0', '0語'),
      ...ranges.map(({ level, from, to }) =>
        item(`heat-${level}`, from === to ? formatNumber(from) : `${formatNumber(from)}–${formatNumber(to)}`),
      ),
    );
  }

  const dateOf = (event) => event.target.dataset?.date;
  scroll.addEventListener('pointerover', (event) => {
    readout.textContent = dateOf(event) ? describe(dateOf(event)) : summary;
  });
  scroll.addEventListener('pointerleave', () => {
    readout.textContent = summary;
  });
  scroll.addEventListener('focusin', (event) => {
    if (dateOf(event)) readout.textContent = describe(dateOf(event));
  });
  scroll.addEventListener('focusout', () => {
    readout.textContent = summary;
  });
  scroll.addEventListener('click', (event) => {
    if (dateOf(event)) onselect(dateOf(event));
  });
  scroll.addEventListener('keydown', (event) => {
    const date = dateOf(event);
    if (!date || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onselect(date);
      return;
    }
    const { from, to } = range();
    const target = {
      ArrowLeft: addDays(date, -7),
      ArrowRight: addDays(date, 7),
      ArrowUp: addDays(date, -1),
      ArrowDown: addDays(date, 1),
      Home: from,
      End: to,
    }[event.key];
    if (!target) return;
    event.preventDefault();
    if (target < from || target > to) return;
    event.target.tabIndex = -1;
    const cell = scroll.querySelector(`[data-date="${target}"]`);
    cell.tabIndex = 0;
    cell.focus();
  });

  return {
    el,
    update(nextState) {
      const focused = scroll.contains(document.activeElement) ? document.activeElement.dataset.date : '';
      state = nextState;
      renderControls();
      renderGrid(focused);
    },
  };
}
