import { createChart } from '../components/chart.js';
import { emptyState, notice, pageHeader, segmented, statGrid } from '../components/common.js';
import { h, keepFocus, srOnly } from '../lib/dom.js';
import { formatDate, formatNumber, formatPercent, NO_VALUE } from '../lib/format.js';
import { axisTicks, categoryRanking, correctionRate, dailySeries, daysInRange, periodRange, totals } from '../lib/stats.js';
import { store } from '../lib/store.js';

const PERIODS = [
  ['week', '7日間'],
  ['month', '30日間'],
  ['all', '全期間'],
];
const TABLE_PAGE = 31;

export function createStats(context) {
  let period = 'month';
  let tableRows = TABLE_PAGE;
  const selector = h('div', {});
  const content = h('div', { class: 'stack' });
  const el = h('div', { class: 'page' }, pageHeader('統計', '語数と訂正の傾向を期間ごとに見られます。', selector), content);

  function render() {
    selector.replaceChildren(
      segmented({
        label: '集計期間',
        value: period,
        options: PERIODS,
        onchange: (value) => context.navigate('stats', { period: value }),
      }),
    );
    if (store.days.length === 0) {
      content.replaceChildren(
        h(
          'section',
          { class: 'card' },
          emptyState('まだ集計できる記録がありません', '日次データが1日分でも届くと、ここに推移が表示されます。', h('a', { class: 'button', href: '#/data' }, 'データを取り込む')),
        ),
      );
      return;
    }

    const range = periodRange(period, store.today, store.days);
    const days = daysInRange(store.days, range);
    const series = dailySeries(store.days, range);
    const total = totals(days);
    const hasDays = days.length > 0;
    const perDay = hasDays ? `記録日の平均 ${formatNumber(Math.round(total.wordCount / days.length))}語` : '記録なし';

    content.replaceChildren(
      ...[
        h(
          'p',
          { class: 'range-line' },
          `${formatDate(range.from)} 〜 ${formatDate(range.to)}`,
          h('span', {}, `${series.length}日中 ${total.recordedDays}日の記録`),
        ),
        total.partialDays > 0 &&
          notice(`一部だけを集計した日が${total.partialDays}日含まれます。語数と件数は、確認できた範囲の合計です。`),
        statGrid([
          { label: '英語の語数', value: hasDays ? total.wordCount : null, unit: '語', note: perDay },
          { label: '確認したメッセージ', value: hasDays ? total.reviewedMessages : null, unit: '件', note: '元のメッセージ数' },
          {
            label: '訂正したメッセージ',
            value: hasDays ? total.correctedMessages : null,
            unit: '件',
            note: `訂正の指摘は${formatNumber(total.correctionCount)}件`,
          },
          {
            label: '訂正が必要だった割合',
            value: total.rate === null ? null : formatPercent(total.rate),
            note: '訂正 ÷ 確認したメッセージ',
          },
        ]),
        chartCard({
          title: '1日ごとの語数',
          type: 'bar',
          points: series.map(({ date, day }) => ({ date, value: day ? day.wordCount : null, partial: day?.coverage === 'partial', day })),
          ticks: axisTicks(Math.max(0, ...days.map((day) => day.wordCount))),
          formatTick: formatNumber,
          describe: ({ date, day }) => `${formatDate(date)}: ${day ? `${formatNumber(day.wordCount)}語${partialNote(day)}` : '記録なし'}`,
          legend: [['swatch-gap', '記録なし'], ['swatch-zero', '0語'], ['swatch-partial', '一部のみ']],
        }),
        chartCard({
          title: '訂正が必要だった割合',
          type: 'line',
          points: series.map(({ date, day }) => ({
            date,
            value: day ? correctionRate(day.correctedMessages, day.reviewedMessages) : null,
            partial: day?.coverage === 'partial',
            day,
          })),
          ticks: [0, 0.25, 0.5, 0.75, 1],
          formatTick: formatPercent,
          describe: ({ date, day, value }) => {
            if (!day) return `${formatDate(date)}: 記録なし`;
            if (value === null) return `${formatDate(date)}: 確認したメッセージなし`;
            return `${formatDate(date)}: ${formatPercent(value)}（${day.reviewedMessages}件中${day.correctedMessages}件）${partialNote(day)}`;
          },
          legend: [['swatch-gap', '記録または確認対象なし'], ['swatch-ring', '一部のみ']],
        }),
        rankingCard(days),
        tableCard(series),
      ].filter(Boolean),
    );
  }

  const partialNote = (day) => (day.coverage === 'partial' ? '（一部のみ集計）' : '');

  function chartCard({ title, legend, ...options }) {
    return h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'card-header' },
        h('h2', {}, title),
        h('p', { class: 'legend' }, legend.map(([className, text]) => h('span', {}, h('i', { class: `swatch ${className}` }), text))),
      ),
      createChart({ label: title, ...options }),
    );
  }

  function rankingCard(days) {
    const ranking = categoryRanking(days);
    const total = ranking.reduce((sum, item) => sum + item.count, 0);
    return h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-header' }, h('h2', {}, '指摘の多いカテゴリ'), h('span', { class: 'count' }, `訂正 ${formatNumber(total)}件中`)),
      ranking.length === 0
        ? h('p', { class: 'card-empty' }, 'この期間に分類された訂正はありません。')
        : h(
            'ol',
            { class: 'ranking' },
            ranking.map(({ category, count, share }, index) => {
              const fill = h('i', {});
              fill.style.width = `${(count / ranking[0].count) * 100}%`;
              return h(
                'li',
                {},
                h('span', { class: 'ranking-place' }, index + 1),
                h('span', { class: 'ranking-name' }, category),
                h('span', { class: 'ranking-bar', 'aria-hidden': 'true' }, fill),
                h('span', { class: 'ranking-count' }, `${formatNumber(count)}件`),
                h('span', { class: 'ranking-share' }, formatPercent(share)),
              );
            }),
          ),
    );
  }

  function tableCard(series) {
    // Over the full history, gaps would drown the table; the charts still show them.
    const rows = (period === 'all' ? series.filter(({ day }) => day) : series).slice().reverse();
    const container = h('section', { class: 'card' });

    const row = ({ date, day }) => {
      const link = h('th', { scope: 'row' }, h('a', { href: `#/journal?date=${date}` }, formatDate(date, { year: period === 'all' })));
      if (!day) return h('tr', { class: 'is-missing' }, link, h('td', { colspan: 5 }, '記録なし'));
      const rate = correctionRate(day.correctedMessages, day.reviewedMessages);
      return h(
        'tr',
        {},
        link,
        h('td', { class: 'number' }, formatNumber(day.wordCount)),
        h('td', { class: 'number' }, formatNumber(day.reviewedMessages)),
        h('td', { class: 'number' }, formatNumber(day.correctedMessages)),
        h('td', { class: 'number' }, rate === null ? [h('span', { 'aria-hidden': 'true' }, NO_VALUE), srOnly('データなし')] : formatPercent(rate)),
        h(
          'td',
          { class: 'summary-cell' },
          day.coverage === 'partial' && h('span', { class: 'badge badge-warning' }, '一部のみ集計'),
          day.summary || 'まとめなし',
        ),
      );
    };

    const renderTable = () => {
      container.replaceChildren(
        h(
          'div',
          { class: 'card-header' },
          h('h2', {}, '日ごとのまとめ'),
          period === 'all' && h('span', { class: 'count' }, '記録のある日だけを表示'),
        ),
        h(
          'div',
          { class: 'table-scroll', tabindex: '0', role: 'region', 'aria-label': '日ごとのまとめの表' },
          h(
            'table',
            { class: 'day-table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', { scope: 'col' }, '日付'),
                ['語数', '確認', '訂正', '割合'].map((name) => h('th', { scope: 'col', class: 'number' }, name)),
                h('th', { scope: 'col' }, 'まとめ'),
              ),
            ),
            h('tbody', {}, rows.slice(0, tableRows).map(row)),
          ),
        ),
        ...(rows.length > tableRows
          ? [
              h(
                'button',
                {
                  type: 'button',
                  class: 'button more-button',
                  'data-focus-key': 'more',
                  onclick: () => {
                    tableRows += TABLE_PAGE;
                    keepFocus(container, renderTable);
                  },
                },
                `さらに表示（残り${rows.length - tableRows}日）`,
              ),
            ]
          : []),
      );
    };
    renderTable();
    return container;
  }

  return {
    el,
    update(params) {
      const next = PERIODS.some(([value]) => value === params.period) ? params.period : 'month';
      if (next !== period) tableRows = TABLE_PAGE;
      period = next;
      keepFocus(el, render);
    },
    refresh: () => keepFocus(el, render),
  };
}
