import { addDays, isValidDate } from '../../shared/dates.js';
import { createCalendar } from '../components/calendar.js';
import {
  coverageBadge,
  diffText,
  emptyState,
  errorState,
  loadingState,
  notice,
  pageHeader,
  searchField,
  selectField,
  statGrid,
} from '../components/common.js';
import { createHeatmap } from '../components/heatmap.js';
import { filterCorrections, uniqueCategories } from '../lib/deck.js';
import { h, icon } from '../lib/dom.js';
import { formatDate, formatNumber, formatPercent } from '../lib/format.js';
import { correctionRate, recurringTopics, totals } from '../lib/stats.js';
import { latestSelectableDate, loadDaily, store } from '../lib/store.js';

export function createJournal(context) {
  const select = (date) => context.navigate('journal', { date });
  const heatmap = createHeatmap({ onselect: select });
  const calendar = createCalendar({ onselect: select });
  const dayTitle = h('h2', { 'aria-live': 'polite' });
  const dayBadge = h('span', {});
  const cards = h('div', {});
  const detail = h('div', { class: 'stack' });
  const topics = h('section', { class: 'card topics-card' });

  const step = (count, label, name) =>
    h(
      'button',
      { type: 'button', class: 'icon-button', 'aria-label': label, onclick: () => select(addDays(selected, count)) },
      icon(name),
    );
  const previous = step(-1, '前の日', 'left');
  const next = step(1, '次の日', 'right');
  const today = h('button', { type: 'button', class: 'button', onclick: () => select(store.today) }, '今日');

  const el = h(
    'div',
    { class: 'page' },
    pageHeader('日誌', 'その日に書いた英語と、訂正の記録です。'),
    h(
      'div',
      { class: 'journal' },
      heatmap.el,
      calendar.el,
      h(
        'section',
        { class: 'journal-day stack', 'aria-label': '選択した日の記録' },
        h(
          'div',
          { class: 'day-header' },
          h('div', { class: 'day-title' }, dayTitle, dayBadge),
          h('div', { class: 'button-row' }, previous, today, next),
        ),
        cards,
        detail,
      ),
      topics,
    ),
  );

  let selected = '';
  let requestId = 0;

  function renderCards(day) {
    const all = totals(store.days);
    const partial = all.partialDays > 0 ? `・一部のみ${all.partialDays}日含む` : '';
    const card = (label, value, unit, total) => ({ label, value, unit, note: `累計 ${total}${partial}` });
    cards.replaceChildren(
      statGrid([
        card('英語の語数', day ? day.wordCount : null, '語', `${formatNumber(all.wordCount)}語`),
        card('確認したメッセージ', day ? day.reviewedMessages : null, '件', `${formatNumber(all.reviewedMessages)}件`),
        card('訂正したメッセージ', day ? day.correctedMessages : null, '件', `${formatNumber(all.correctedMessages)}件`),
        card('訂正が必要だった割合', rateText(day), '', formatPercent(all.rate)),
      ]),
    );
  }

  function rateText(day) {
    const rate = day ? correctionRate(day.correctedMessages, day.reviewedMessages) : null;
    return rate === null ? null : formatPercent(rate);
  }

  function renderTopics() {
    const items = recurringTopics(store.days, selected).slice(0, 5);
    topics.replaceChildren(
      h('div', { class: 'card-header' }, h('h2', {}, 'この日のテーマ')),
      items.length === 0
        ? h('p', { class: 'card-empty' }, store.byDate.has(selected) ? '訂正はありません。' : '記録がありません。')
        : h(
            'ol',
            { class: 'topic-list' },
            items.map((item) =>
              h(
                'li',
                {},
                h('span', { class: 'topic-name' }, item.category),
                h('span', { class: 'topic-count' }, `${item.count}件`),
                h(
                  'span',
                  { class: 'topic-note' },
                  item.recentDays > 1
                    ? `直近30日で${item.recentDays}日・計${item.recentCount}件`
                    : '直近30日ではこの日だけ',
                ),
              ),
            ),
          ),
    );
  }

  async function renderDetail(day) {
    requestId += 1;
    const id = requestId;
    if (!day) {
      const isFirstUse = store.days.length === 0;
      detail.replaceChildren(
        h(
          'section',
          { class: 'card' },
          isFirstUse
            ? emptyState(
                'まだ記録がありません',
                '日次データが届くと、ここに語数と訂正が表示されます。手元のJSONから取り込むこともできます。',
                h('a', { class: 'button', href: '#/data' }, 'データを取り込む'),
              )
            : emptyState(
                'この日の記録はありません',
                '英語を書かなかった日（0語）とは区別しています。',
                h(
                  'button',
                  { type: 'button', class: 'button', onclick: () => select(store.days.at(-1).date) },
                  '最新の記録を見る',
                ),
              ),
        ),
      );
      return;
    }
    detail.replaceChildren(h('section', { class: 'card' }, loadingState()));
    try {
      const daily = await loadDaily(day.date);
      if (id !== requestId) return;
      detail.replaceChildren(
        ...[
          daily.coverage === 'partial' &&
            notice('この日は会話の一部だけを集計しています。数値は確認できた範囲のもので、1日の合計ではありません。'),
          daily.summary !== '' &&
            h('section', { class: 'card' }, h('div', { class: 'card-header' }, h('h2', {}, 'まとめ')), h('p', { class: 'prose' }, daily.summary)),
          correctionSection(daily),
          daily.phrases.length > 0 && phraseSection(daily.phrases),
        ].filter(Boolean),
      );
    } catch (error) {
      if (id !== requestId) return;
      detail.replaceChildren(h('section', { class: 'card' }, errorState(error, () => renderDetail(day))));
    }
  }

  function correctionSection({ corrections, reviewedMessages }) {
    const count = h('span', { class: 'count', role: 'status' });
    const header = h('div', { class: 'card-header' }, h('h2', {}, '訂正'), count);
    if (corrections.length === 0) {
      count.textContent = '0件';
      return h(
        'section',
        { class: 'card' },
        header,
        reviewedMessages > 0
          ? emptyState('訂正はありません', `確認した${formatNumber(reviewedMessages)}件のメッセージに、訂正の記録はありません。`)
          : emptyState('確認対象のメッセージがありません', 'この日は、確認した英語のメッセージが0件でした。'),
      );
    }

    const numbered = new Map(corrections.map((item, index) => [item.id, index + 1]));
    const filter = { query: '', category: '' };
    const list = h('ol', { class: 'correction-list' });
    const toggle = h('button', { type: 'button', class: 'button button-quiet', onclick: toggleAll });

    function updateToggle() {
      const items = [...list.querySelectorAll('details')];
      toggle.hidden = items.length === 0;
      toggle.textContent = items.some((item) => !item.open) ? 'すべて開く' : 'すべて閉じる';
    }
    function toggleAll() {
      const items = [...list.querySelectorAll('details')];
      const open = items.some((item) => !item.open);
      for (const item of items) item.open = open;
      updateToggle();
    }
    function render() {
      const visible = filterCorrections(corrections, filter);
      count.textContent = visible.length === corrections.length ? `${corrections.length}件` : `${visible.length} / ${corrections.length}件`;
      list.replaceChildren(
        ...(visible.length > 0
          ? visible.map((item) => correctionItem(item, numbered.get(item.id), updateToggle))
          : [h('li', {}, emptyState('一致する訂正がありません', '検索語またはカテゴリを変えてください。'))]),
      );
      updateToggle();
    }
    const update = (change) => {
      Object.assign(filter, change);
      render();
    };
    render();

    return h(
      'section',
      { class: 'card' },
      header,
      h(
        'div',
        { class: 'toolbar' },
        searchField({ label: '訂正を検索', value: '', oninput: (query) => update({ query }) }),
        selectField({
          label: 'カテゴリで絞り込む',
          value: '',
          options: [['', 'すべてのカテゴリ'], ...uniqueCategories(corrections).map((name) => [name, name])],
          onchange: (category) => update({ category }),
        }),
        toggle,
      ),
      list,
    );
  }

  function correctionItem(item, number, ontoggle) {
    return h(
      'li',
      { class: 'correction' },
      h(
        'div',
        { class: 'correction-meta' },
        h('span', { class: 'correction-number' }, `#${number}`),
        h('span', { class: 'label' }, item.category),
      ),
      diffText(item.original, item.corrected),
      h('p', { class: 'correction-reason' }, item.reason),
      h(
        'details',
        { ontoggle },
        h('summary', {}, '全文を見る'),
        h(
          'dl',
          { class: 'sentence-pair' },
          h('div', { class: 'line line-old' }, h('dt', {}, '原文'), h('dd', { lang: 'en' }, item.original)),
          h('div', { class: 'line line-new' }, h('dt', {}, '訂正文'), h('dd', { lang: 'en' }, item.corrected)),
        ),
        h('p', { class: 'correction-id' }, 'ID ', h('code', {}, item.id)),
      ),
    );
  }

  function phraseSection(phrases) {
    return h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'card-header' },
        h('h2', {}, 'この日に追加したフレーズ'),
        h('a', { href: '#/phrases' }, 'すべて見る'),
      ),
      h(
        'ul',
        { class: 'mini-phrases' },
        phrases.map((phrase) =>
          h('li', {}, h('span', {}, phrase.japanese), h('span', { lang: 'en', class: 'phrase-english' }, phrase.english)),
        ),
      ),
    );
  }

  function render() {
    const latest = latestSelectableDate();
    const day = store.byDate.get(selected);
    const shared = { days: store.days, byDate: store.byDate, today: store.today, latest, selected };
    heatmap.update(shared);
    calendar.update(shared);
    dayTitle.textContent = formatDate(selected);
    dayBadge.replaceChildren(day ? coverageBadge(day.coverage) : h('span', { class: 'badge' }, '記録なし'));
    next.disabled = selected >= latest;
    today.disabled = selected === store.today;
    renderCards(day);
    renderTopics();
    renderDetail(day);
  }

  return {
    el,
    update({ date }) {
      const isUsable = isValidDate(date) && date <= latestSelectableDate();
      selected = isUsable ? date : (store.days.at(-1)?.date ?? store.today);
      render();
    },
    refresh: render,
  };
}
