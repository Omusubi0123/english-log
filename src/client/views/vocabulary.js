import { emptyState, errorState, loadingState, pageHeader, searchField, selectField } from '../components/common.js';
import { h } from '../lib/dom.js';
import { formatDate, formatNumber } from '../lib/format.js';
import { loadVocabulary, store } from '../lib/store.js';
import { filterVocabulary, groupByDate, vocabularyDates } from '../lib/vocabulary.js';

const VOCABULARY_PAGE = 100;

export function createVocabulary() {
  let filter = { query: '', date: '' };
  let visibleCount = VOCABULARY_PAGE;

  const toolbar = h('div', { class: 'toolbar' });
  const count = h('span', { class: 'count', role: 'status' });
  const body = h('div', { class: 'stack' });
  const el = h(
    'div',
    { class: 'page page-narrow' },
    pageHeader('単語集', '学習メモから登録した英語と日本語です。'),
    h('div', { class: 'stack' }, h('div', { class: 'filter-row' }, toolbar, count), body),
  );

  function apply(change) {
    filter = { ...filter, ...change };
    visibleCount = VOCABULARY_PAGE;
    renderBody();
  }

  function renderToolbar() {
    toolbar.replaceChildren(
      searchField({ label: '単語を検索', value: filter.query, oninput: (query) => apply({ query }) }),
      selectField({
        label: '投稿日で絞り込む',
        value: filter.date,
        options: [
          ['', 'すべての日付'],
          ...vocabularyDates(store.vocabulary).map(([date, total]) => [date, `${formatDate(date)} ${formatNumber(total)}件`]),
        ],
        onchange: (date) => apply({ date }),
      }),
    );
  }

  const messageCard = (title, text) => h('section', { class: 'card' }, emptyState(title, text));

  // An empty side is waiting for a translation, unless a usage note stands in for it.
  function side(entry, name, attributes) {
    if (entry[name] === '') {
      return h('span', { class: 'vocabulary-pending' }, entry.usageNote ? '' : '訳の補完待ち（原文のみ）');
    }
    return h(
      'span',
      attributes,
      entry[name],
      entry.translationGenerated === name && h('span', { class: 'badge', lang: 'ja' }, 'AI補足'),
    );
  }

  const dateCard = ({ date, entries }) =>
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-header' }, h('h2', {}, formatDate(date))),
      h(
        'ul',
        { class: 'vocabulary-list' },
        entries.map((entry) =>
          h(
            'li',
            {},
            side(entry, 'english', { class: 'phrase-english', lang: 'en' }),
            side(entry, 'japanese', { class: 'phrase-japanese' }),
            entry.note && h('span', { class: 'vocabulary-note' }, `メモ: ${entry.note}`),
            entry.usageNote &&
              h('span', { class: 'vocabulary-note' }, h('span', { class: 'badge' }, 'AI用法メモ'), ` ${entry.usageNote}`),
          ),
        ),
      ),
    );

  function renderBody() {
    const matches = filterVocabulary(store.vocabulary, filter);
    count.textContent = store.vocabulary.length > 0 ? `${formatNumber(matches.length)}件` : '';
    if (store.vocabulary.length === 0) {
      body.replaceChildren(messageCard('まだ単語がありません', '取り込んだ学習メモが、ここに並びます。'));
      return;
    }
    if (matches.length === 0) {
      body.replaceChildren(messageCard('一致する単語がありません', '検索語や日付を変えてください。'));
      return;
    }
    body.replaceChildren(...groupByDate(matches.slice(0, visibleCount)).map(dateCard));
    const rest = matches.length - visibleCount;
    if (rest <= 0) return;
    const showMore = () => {
      visibleCount += VOCABULARY_PAGE;
      renderBody();
    };
    body.append(h('button', { type: 'button', class: 'button more-button', onclick: showMore }, `さらに表示（残り${rest}件）`));
  }

  async function load() {
    body.replaceChildren(h('section', { class: 'card' }, loadingState()));
    try {
      await loadVocabulary();
    } catch (error) {
      body.replaceChildren(h('section', { class: 'card' }, errorState(error, load)));
      return;
    }
    // A date that no longer exists would leave the list empty with nothing selected.
    if (!store.vocabulary.some((entry) => entry.date === filter.date)) filter.date = '';
    renderToolbar();
    renderBody();
  }

  return { el, update: load, refresh: load };
}
