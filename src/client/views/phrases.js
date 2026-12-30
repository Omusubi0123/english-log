import { createCalendar } from '../components/calendar.js';
import { emptyState, errorState, loadingState, pageHeader, searchField, segmented, selectField } from '../components/common.js';
import {
  countByDate,
  filterPhrases,
  parsePhraseRoute,
  phraseProgress,
  phraseRouteParams,
  shuffled,
  uniqueCategories,
} from '../lib/deck.js';
import { h, icon, keepFocus } from '../lib/dom.js';
import { formatDate, formatNumber, formatPercent } from '../lib/format.js';
import { latestSelectableDate, loadPhrases, savePhraseStatus, store } from '../lib/store.js';

const LIST_PAGE = 60;
const STATUS_LABELS = { new: '未学習', learned: '習得済み', later: 'あとで練習' };
const PHRASE_DAYS = {
  describe: (date, added) => `${formatDate(date)}、${added ? `フレーズ${formatNumber(added)}件` : 'フレーズなし'}`,
  mark: (added) => h('span', { class: 'calendar-count' }, formatNumber(added)),
  legend: () => h('span', {}, '数字は追加した件数（絞り込みを反映）'),
};

export function createPhrases(context) {
  let params = {};
  let mode = 'list';
  let date = ''; // Only ever set in calendar mode.
  let filter = { query: '', category: '', status: '' };
  let visibleCount = LIST_PAGE;
  let deck = [];
  let position = 0;
  let isShuffled = false;
  let isRevealed = false;
  let isReady = false;
  const saving = new Set();

  const modeSwitch = h('div', {});
  const progress = h('div', {});
  const toolbar = h('div', { class: 'toolbar' });
  const count = h('span', { class: 'count', role: 'status' });
  const body = h('div', {});
  const selectDate = (value) => context.navigate('phrases', phraseRouteParams({ mode: 'calendar', date: value }));
  const calendar = createCalendar({ onselect: selectDate, days: PHRASE_DAYS });
  const dayTitle = h('h2', { tabindex: '-1', 'aria-live': 'polite' });
  const allDates = h('button', { type: 'button', class: 'button', onclick: () => selectDate('') }, 'すべての日付を表示');
  const dayHeader = h('div', { class: 'day-header' }, dayTitle, allDates);
  const browser = h('div', {}, calendar.el, h('div', { class: 'phrase-results stack' }, dayHeader, body));
  calendar.el.hidden = true;
  dayHeader.hidden = true;
  // A permanent live region: regions inserted together with their text are not read out.
  const announcer = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  const el = h(
    'div',
    { class: 'page' },
    pageHeader('フレーズ', '言いたかった日本語と、その英語表現です。', modeSwitch),
    h('div', { class: 'stack' }, progress, h('div', { class: 'filter-row' }, toolbar, count), browser),
    announcer,
  );

  const matching = () => filterPhrases(store.phrases, { ...filter, date });
  const byId = (id) => store.phrases.find((phrase) => phrase.id === id);

  function renderModeSwitch() {
    keepFocus(modeSwitch, () =>
      modeSwitch.replaceChildren(
        segmented({
          label: '表示モード',
          value: mode,
          options: [['list', '一覧'], ['calendar', 'カレンダー'], ['practice', '練習']],
          onchange: (value) => {
            // Pressing the current mode again must not drop the selected date.
            if (value !== mode) context.navigate('phrases', phraseRouteParams({ mode: value }));
          },
        }),
      ),
    );
  }

  function renderProgress() {
    const { total, learned, later, fresh } = phraseProgress(store.phrases);
    const bar = h('i', {});
    bar.style.width = `${total > 0 ? (learned / total) * 100 : 0}%`;
    progress.replaceChildren(
      h(
        'section',
        { class: 'card progress-card', 'aria-label': '学習の進み具合' },
        h(
          'p',
          { class: 'progress-main' },
          h('strong', {}, formatNumber(learned)),
          ` / ${formatNumber(total)} 習得済み`,
          total > 0 && h('span', { class: 'muted' }, formatPercent(learned / total)),
        ),
        h('div', { class: 'progress-bar', 'aria-hidden': 'true' }, bar),
        h('p', { class: 'progress-detail' }, h('span', {}, `あとで練習 ${formatNumber(later)}`), h('span', {}, `未学習 ${formatNumber(fresh)}`)),
      ),
    );
  }

  function renderToolbar() {
    toolbar.replaceChildren(
      searchField({ label: 'フレーズを検索', value: filter.query, oninput: (query) => applyFilter({ query }) }),
      selectField({
        label: 'カテゴリで絞り込む',
        value: filter.category,
        options: [['', 'すべてのカテゴリ'], ...uniqueCategories(store.phrases).map((name) => [name, name])],
        onchange: (category) => applyFilter({ category }),
      }),
      selectField({
        label: '学習状況で絞り込む',
        value: filter.status,
        options: [['', 'すべての状況'], ...Object.entries(STATUS_LABELS)],
        onchange: (status) => applyFilter({ status }),
      }),
    );
  }

  function applyFilter(change) {
    filter = { ...filter, ...change };
    visibleCount = LIST_PAGE;
    buildDeck();
    renderBody();
  }

  /** The deck is a snapshot, so a card does not vanish when its status changes. */
  function buildDeck() {
    const ids = matching().map((phrase) => phrase.id);
    deck = isShuffled ? shuffled(ids) : ids;
    position = 0;
    isRevealed = false;
  }

  const newestPhraseDate = () =>
    store.phrases.reduce((newest, phrase) => (phrase.dateAdded > newest ? phrase.dateAdded : newest), '');

  /** The day list is loaded separately, so the newest phrase may be ahead of it. */
  function latestDate() {
    const newest = newestPhraseDate();
    const latest = latestSelectableDate();
    return newest > latest ? newest : latest;
  }

  function renderCalendar(action) {
    const isShown = mode === 'calendar' && store.phrases.length > 0;
    browser.className = isShown ? 'phrase-browser' : '';
    calendar.el.hidden = !isShown;
    dayHeader.hidden = !isShown;
    if (!isShown) return;
    dayTitle.textContent = date === '' ? 'すべての日付' : `${formatDate(date)}に追加`;
    allDates.hidden = date === '';
    calendar[action]({
      byDate: countByDate(filterPhrases(store.phrases, filter)),
      today: store.today,
      latest: latestDate(),
      selected: date,
      initial: newestPhraseDate(),
    });
  }

  /** Navigation passes 'update'; the default 'refresh' keeps the month being viewed. */
  function renderBody(calendarAction = 'refresh') {
    renderCalendar(calendarAction);
    keepFocus(body, () => {
      if (store.phrases.length === 0) {
        count.textContent = '';
        body.replaceChildren(
          h('section', { class: 'card' }, emptyState('まだフレーズがありません', '日次データに含まれるフレーズが、ここに少しずつ増えていきます。')),
        );
        return;
      }
      const total = mode === 'practice' ? deck.length : matching().length;
      count.textContent = `${formatNumber(total)}件`;
      if (date !== '' && !store.phrases.some((phrase) => phrase.dateAdded === date)) {
        body.replaceChildren(
          h(
            'section',
            { class: 'card' },
            emptyState(
              'この日に追加したフレーズはありません',
              'カレンダーで数字のある日を選んでください。同じフレーズは、最初に追加した日にだけ表示されます。',
            ),
          ),
        );
      } else if (total === 0) {
        body.replaceChildren(
          h(
            'section',
            { class: 'card' },
            emptyState(
              '一致するフレーズがありません',
              '検索語や絞り込みを変えてください。',
              h(
                'button',
                {
                  type: 'button',
                  class: 'button',
                  onclick: () => {
                    applyFilter({ query: '', category: '', status: '' });
                    renderToolbar();
                  },
                },
                '条件をクリア',
              ),
            ),
          ),
        );
      } else if (mode === 'practice') renderPractice();
      else renderList();
    });
  }

  function statusButtons(phrase, { shortcuts = false } = {}) {
    const button = (status, label, name, key) => {
      const isActive = phrase.status === status;
      return h(
        'button',
        {
          type: 'button',
          class: `button status-button status-${status}`,
          'aria-pressed': String(isActive),
          'aria-disabled': saving.has(phrase.id) ? 'true' : null,
          'data-focus-key': `${status}:${phrase.id}`,
          onclick: () => changeStatus(phrase, status),
        },
        icon(name),
        label,
        shortcuts && h('kbd', { 'aria-hidden': 'true' }, key),
      );
    };
    return [button('learned', '習得済み', 'check', 'L'), button('later', 'あとで練習', 'later', 'P')];
  }

  /** Pressing the active status again returns the phrase to "new". */
  async function changeStatus(phrase, status) {
    if (saving.has(phrase.id)) return;
    const nextStatus = phrase.status === status ? 'new' : status;
    saving.add(phrase.id);
    try {
      await savePhraseStatus(phrase.id, nextStatus);
      // The pressed button shows the result; this only tells screen readers.
      announcer.textContent = `「${STATUS_LABELS[nextStatus]}」にしました`;
    } catch (error) {
      context.notify(error.message, 'error');
    }
    saving.delete(phrase.id);
    if (!store.phrases) return;
    renderProgress();
    renderBody();
  }

  function renderList() {
    const phrases = matching();
    body.replaceChildren(
      h('ul', { class: 'phrase-grid', tabindex: '-1', 'data-focus-fallback': true }, phrases.slice(0, visibleCount).map(phraseCard)),
      ...(phrases.length > visibleCount
        ? [
            h(
              'button',
              {
                type: 'button',
                class: 'button more-button',
                'data-focus-key': 'more',
                onclick: () => {
                  visibleCount += LIST_PAGE;
                  renderBody();
                },
              },
              `さらに表示（残り${phrases.length - visibleCount}件）`,
            ),
          ]
        : []),
    );
  }

  function phraseCard(phrase) {
    return h(
      'li',
      { class: 'card phrase-card' },
      h('div', { class: 'phrase-meta' }, h('span', { class: 'label' }, phrase.category), h('span', {}, `${formatDate(phrase.dateAdded)}に追加`)),
      h('p', { class: 'phrase-japanese' }, phrase.japanese),
      h('p', { class: 'phrase-english', lang: 'en' }, phrase.english),
      phrase.example && h('p', { class: 'phrase-example', lang: 'en' }, phrase.example),
      h('div', { class: 'phrase-actions' }, statusButtons(phrase)),
    );
  }

  function renderPractice() {
    const phrase = byId(deck[position]);
    const control = (key, label, name, onclick, disabled) =>
      h(
        'button',
        { type: 'button', class: 'button', 'data-focus-key': key, disabled, onclick },
        name === 'left' && icon(name),
        label,
        name === 'right' && icon(name),
      );

    body.replaceChildren(
      h(
        'section',
        { class: 'practice', 'aria-label': '練習カード' },
        h(
          'div',
          { class: 'practice-top' },
          h('span', { class: 'practice-position' }, `${position + 1} / ${deck.length}`),
          h(
            'button',
            { type: 'button', class: 'button', 'aria-pressed': String(isShuffled), 'data-focus-key': 'shuffle', onclick: toggleShuffle },
            icon('shuffle'),
            'シャッフル',
            h('kbd', { 'aria-hidden': 'true' }, 'S'),
          ),
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'practice-card',
            'aria-expanded': String(isRevealed),
            'data-focus-key': 'card',
            'data-focus-fallback': true,
            onclick: toggleReveal,
          },
          h('span', { class: 'practice-category' }, phrase.category),
          h('span', { class: 'practice-japanese' }, phrase.japanese),
          isRevealed
            ? h(
                'span',
                { class: 'practice-answer', lang: 'en' },
                h('span', { class: 'practice-english' }, phrase.english),
                phrase.example && h('span', { class: 'practice-example' }, phrase.example),
              )
            : h('span', { class: 'practice-hint' }, '英語で言ってから、押して答えを見る'),
        ),
        h(
          'div',
          { class: 'practice-controls' },
          control('previous', '前へ', 'left', () => move(-1), position === 0),
          h('div', { class: 'practice-status' }, statusButtons(phrase, { shortcuts: true })),
          control('next', '次へ', 'right', () => move(1), position === deck.length - 1),
        ),
        h(
          'p',
          { class: 'shortcut-help' },
          h('span', {}, h('kbd', {}, 'Space'), '答えを見る'),
          h('span', {}, h('kbd', {}, '←'), h('kbd', {}, '→'), '前後のカード'),
          h('span', {}, h('kbd', {}, 'L'), '習得済み'),
          h('span', {}, h('kbd', {}, 'P'), 'あとで練習'),
        ),
      ),
    );
  }

  function toggleReveal() {
    isRevealed = !isRevealed;
    renderBody();
    const phrase = byId(deck[position]);
    announcer.textContent = isRevealed ? phrase.english : phrase.japanese;
  }

  function move(step) {
    const target = position + step;
    if (target < 0 || target >= deck.length) return;
    position = target;
    isRevealed = false;
    renderBody();
    announcer.textContent = `${position + 1}枚目、${byId(deck[position]).japanese}`;
  }

  function toggleShuffle() {
    isShuffled = !isShuffled;
    buildDeck();
    renderBody();
    context.notify(isShuffled ? 'シャッフルして最初のカードに戻りました' : '元の順番に戻しました');
  }

  function onKeydown(event) {
    if (mode !== 'practice' || !isReady || deck.length === 0) return;
    if (event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target.closest?.('input, select, textarea')) return;
    const isActivation = event.key === ' ' || event.key === 'Enter';
    if (isActivation && event.target.closest?.('button, a')) return;
    const phrase = byId(deck[position]);
    const action = {
      ' ': toggleReveal,
      Enter: toggleReveal,
      ArrowLeft: () => move(-1),
      ArrowRight: () => move(1),
      l: () => changeStatus(phrase, 'learned'),
      p: () => changeStatus(phrase, 'later'),
      s: toggleShuffle,
    }[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }

  /** Applies the URL and reports whether the mode or the date changed. */
  function applyRoute() {
    const route = parsePhraseRoute(params, latestDate());
    const changed = route.mode !== mode || route.date !== date;
    if (route.date !== date) visibleCount = LIST_PAGE;
    ({ mode, date } = route);
    renderModeSwitch();
    return changed;
  }

  async function load() {
    isReady = false;
    // Dates can only be checked once the phrases are here; the mode is known already.
    ({ mode, date } = parsePhraseRoute(params, ''));
    renderModeSwitch();
    body.replaceChildren(h('section', { class: 'card' }, loadingState()));
    try {
      await loadPhrases();
    } catch (error) {
      body.replaceChildren(h('section', { class: 'card' }, errorState(error, load)));
      return;
    }
    isReady = true;
    applyRoute();
    buildDeck();
    renderProgress();
    renderToolbar();
    renderBody('update');
  }

  document.addEventListener('keydown', onKeydown);

  return {
    el,
    update(nextParams) {
      params = nextParams;
      // Reloading the day list also drops the phrases, so isReady alone is not enough.
      if (!isReady || !store.phrases) {
        load();
        return;
      }
      if (!applyRoute()) return;
      const wasCleared = document.activeElement === allDates;
      buildDeck();
      renderBody('update');
      // That button is hidden once pressed; keep the keyboard position next to it.
      if (wasCleared && allDates.hidden) dayTitle.focus();
    },
    destroy() {
      document.removeEventListener('keydown', onKeydown);
    },
  };
}
