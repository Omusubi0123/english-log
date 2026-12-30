import { emptyState, errorState, loadingState, pageHeader, searchField, segmented, selectField } from '../components/common.js';
import { h, icon, keepFocus, srOnly } from '../lib/dom.js';
import { formatDate, formatNumber, formatPercent, WEEKDAYS } from '../lib/format.js';
import { loadVocabulary, store } from '../lib/store.js';
import {
  buildWordHeatmap,
  cardDirection,
  cardEntryId,
  cardSides,
  createDeck,
  filterEntries,
  flipCard,
  heatmapTarget,
  isPracticable,
  keyAction,
  learningCounts,
  moveCard,
  paginate,
  reconcileDeck,
  redirectDeck,
  saveVocabularyLearned,
  SOURCE_LABELS,
  wordsByDate,
} from '../lib/vocabulary-learning.js';

const NO_FILTER = { query: '', date: '', status: '' };

// Which language leads each list row. Not a filter and not the practice direction;
// kept while the page stays open, across view modes and visits.
let primaryLanguage = 'english';

export function createVocabulary(context) {
  let mode = 'list';
  let filter = { ...NO_FILTER };
  let page = 0;
  let direction = 'original';
  let isShuffled = false;
  let deck = null;
  let isReady = false;
  let isDestroyed = false;
  let heatCursor = '';
  let needsHeatScroll = true;
  const saving = new Set();
  const openNotes = new Set();

  const modeSwitch = h('div', {});
  const summary = h('div', {});
  const heatmap = h('div', {});
  const toolbar = h('div', { class: 'toolbar' });
  const statusSwitch = h('div', {});
  const count = h('span', { class: 'count', role: 'status' });
  const languageSwitch = h('div', { class: 'vx-language' });
  const filterRow = h('div', { class: 'filter-row vx-filter-row' }, toolbar, statusSwitch, count, languageSwitch);
  const body = h('div', { class: 'vx-results' });
  const announcer = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  const el = h(
    'div',
    { class: 'page vx' },
    pageHeader('単語集', '学習メモから登録した英語と日本語です。', modeSwitch),
    h('div', { class: 'stack' }, summary, heatmap, filterRow, body),
    announcer,
  );

  const matching = () => filterEntries(store.vocabulary, filter);
  const byId = (id) => store.vocabulary.find((entry) => entry.id === id);
  const sourceLabel = (entry) => SOURCE_LABELS[entry.sourceLanguage] ?? SOURCE_LABELS.unknown;

  /** The word and both sides of the card the deck is on. */
  function currentCard() {
    const key = deck.ids[deck.position];
    const entry = key === undefined ? undefined : byId(cardEntryId(key));
    return entry && { entry, ...cardSides(entry, cardDirection(key, entry, direction)) };
  }

  function applyFilter(change) {
    filter = { ...filter, ...change };
    page = 0;
    deck = null;
    renderStatusSwitch();
    renderBody();
  }

  /** For changes made outside the toolbar, which must then show the new values. */
  function applyOutsideFilter(change) {
    applyFilter(change);
    renderToolbar();
    renderHeatmap();
  }

  function renderModeSwitch() {
    keepFocus(modeSwitch, () =>
      modeSwitch.replaceChildren(
        segmented({
          label: '表示モード',
          value: mode,
          options: [['list', '一覧'], ['cards', '単語カード']],
          onchange: (value) => {
            if (value === mode) return;
            mode = value;
            deck = null;
            renderModeSwitch();
            renderLanguageSwitch();
            if (isReady && store.vocabulary) renderBody();
          },
        }),
      ),
    );
  }

  function renderSummary() {
    const { total, known, unlearned } = learningCounts(store.vocabulary);
    const tile = (tone, label, value, unit) =>
      h(
        'div',
        { class: `vx-tile vx-${tone}` },
        h('dt', {}, label),
        h('dd', {}, h('strong', {}, formatNumber(value)), h('span', {}, unit)),
      );
    const bar = h('i', {});
    bar.style.width = `${total > 0 ? (known / total) * 100 : 0}%`;
    summary.replaceChildren(
      h(
        'dl',
        { class: 'vx-tiles' },
        tile('blue', '登録した単語', total, '件'),
        tile('green', '覚えた', known, '件'),
        tile('purple', 'これから', unlearned, '件'),
        tile('blue', '投稿した日', wordsByDate(store.vocabulary).size, '日'),
      ),
      h(
        'div',
        { class: 'vx-progress' },
        h('div', { class: 'vx-progress-bar', 'aria-hidden': 'true' }, bar),
        h('span', {}, `習得率 ${formatPercent(total > 0 ? known / total : null)}`),
      ),
    );
  }

  function renderToolbar() {
    const dates = [...wordsByDate(store.vocabulary)].sort(([a], [b]) => (a < b ? 1 : -1));
    toolbar.replaceChildren(
      searchField({ label: '単語を検索', value: filter.query, oninput: (query) => applyFilter({ query }) }),
      selectField({
        label: '投稿日で絞り込む',
        value: filter.date,
        options: [['', 'すべての日付'], ...dates.map(([date, total]) => [date, `${formatDate(date)} ${formatNumber(total)}件`])],
        onchange: (date) => {
          applyFilter({ date });
          renderHeatmap();
        },
      }),
    );
  }

  function renderStatusSwitch() {
    keepFocus(statusSwitch, () =>
      statusSwitch.replaceChildren(
        segmented({
          label: '習得状況で絞り込む',
          value: filter.status,
          options: [['', 'すべて'], ['unlearned', '未習得'], ['known', '覚えた']],
          onchange: (status) => applyFilter({ status }),
        }),
      ),
    );
  }

  /** Only the list has a leading language; the cards have their own direction. */
  function renderLanguageSwitch() {
    languageSwitch.hidden = mode !== 'list';
    keepFocus(languageSwitch, () =>
      languageSwitch.replaceChildren(
        segmented({
          label: '一覧の表示言語',
          value: primaryLanguage,
          options: [['english', '英語メイン'], ['japanese', '日本語メイン']],
          onchange: (value) => {
            primaryLanguage = value;
            renderLanguageSwitch();
            if (isReady && store.vocabulary) renderBody();
          },
        }),
      ),
    );
  }

  const describeDay = ({ date, count: total }) => `${formatDate(date)}: ${total > 0 ? `${formatNumber(total)}語` : '投稿なし'}`;

  function selectDay(date) {
    heatCursor = date;
    applyFilter({ date: filter.date === date ? '' : date });
    renderToolbar();
    renderHeatmap();
  }

  /** Counts every word, whatever the search and the check filter say. */
  function renderHeatmap() {
    const model = buildWordHeatmap(store.vocabulary, store.today);
    if (!model || store.vocabulary.length === 0) {
      heatmap.replaceChildren();
      return;
    }
    const scroller = heatmap.querySelector('.heatmap-scroll');
    const hadFocus = Boolean(scroller?.contains(document.activeElement));
    const left = scroller?.scrollLeft ?? 0;
    const days = new Map(model.weeks.flat().filter(Boolean).map((day) => [day.date, day]));
    const cursor = [heatCursor, filter.date, model.to].find((date) => days.has(date));
    const overview = `この1年で ${formatNumber(model.total)}語 / ${formatNumber(model.activeDays)}日に投稿`;
    const readout = h('p', { class: 'heatmap-readout' }, overview);

    const cell = (day) =>
      day
        ? h('td', {
            class: `heat heat-${day.level}`,
            role: 'gridcell',
            tabindex: day.date === cursor ? '0' : '-1',
            title: describeDay(day),
            'aria-label': describeDay(day),
            'aria-selected': String(day.date === filter.date),
            dataset: { date: day.date },
          })
        : h('td', { class: 'heat-blank' });
    const table = h(
      'table',
      { class: 'heatmap', role: 'grid', 'aria-label': '日ごとの単語数。矢印キーで移動し、Enterで日付を絞り込み' },
      h(
        'thead',
        { 'aria-hidden': 'true' },
        h(
          'tr',
          {},
          h('td', { class: 'heat-weekday' }),
          model.months.map(({ month, span }) =>
            h('td', { class: 'heat-month', colspan: span }, span > 1 ? `${Number(month.slice(5))}月` : ''),
          ),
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
            model.weeks.map((week) => cell(week[weekday])),
          ),
        ),
      ),
    );

    const dayOf = (event) => days.get(event.target.dataset?.date);
    const show = (event) => {
      const day = dayOf(event);
      readout.textContent = day ? describeDay(day) : overview;
    };
    const scroll = h(
      'div',
      {
        class: 'heatmap-scroll',
        onpointerover: show,
        onpointerleave: () => {
          readout.textContent = overview;
        },
        onfocusin: show,
        onfocusout: () => {
          readout.textContent = overview;
        },
        onclick: (event) => {
          if (dayOf(event)) selectDay(dayOf(event).date);
        },
        onkeydown: (event) => {
          const day = dayOf(event);
          if (!day || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            selectDay(day.date);
            return;
          }
          if (!/^(Arrow|Home|End)/.test(event.key)) return;
          // Also at the edge of the grid, so that the key never turns the page.
          event.preventDefault();
          const target = heatmapTarget(day.date, event.key, model);
          if (!target) return;
          heatCursor = target;
          event.target.tabIndex = -1;
          const next = scroll.querySelector(`[data-date="${target}"]`);
          next.tabIndex = 0;
          next.focus();
        },
      },
      table,
    );

    const legendItem = (level, text) => h('span', {}, h('i', { class: `heat heat-${level}` }), text);
    heatmap.replaceChildren(
      h(
        'section',
        { class: 'card vx-heatmap', 'aria-label': '投稿日ごとの単語数' },
        h(
          'div',
          { class: 'card-header' },
          h('h2', {}, '単語の草'),
          filter.date !== '' &&
            h(
              'button',
              { type: 'button', class: 'button button-quiet', onclick: () => applyOutsideFilter({ date: '' }) },
              `${formatDate(filter.date)}の絞り込みを解除`,
            ),
        ),
        scroll,
        h(
          'div',
          { class: 'heatmap-footer' },
          readout,
          h(
            'p',
            { class: 'legend' },
            legendItem(0, '0語'),
            model.ranges.map(({ level, from, to }) =>
              legendItem(level, from === to ? formatNumber(from) : `${formatNumber(from)}–${formatNumber(to)}`),
            ),
          ),
        ),
      ),
    );
    if (hadFocus) scroll.querySelector('[tabindex="0"]')?.focus({ preventScroll: true });
    if (needsHeatScroll) {
      needsHeatScroll = false;
      requestAnimationFrame(() => {
        scroll.scrollLeft = scroll.scrollWidth;
      });
    } else {
      scroll.scrollLeft = left;
    }
  }

  const aiBadge = (text) => h('span', { class: 'badge vx-ai', lang: 'ja' }, text);

  function notes(entry, tag = 'p') {
    return [
      entry.note && h(tag, { class: 'vx-note' }, h('span', { class: 'vx-note-label' }, 'メモ'), entry.note),
      entry.usageNote && h(tag, { class: 'vx-note vx-usage' }, aiBadge('AI用法メモ'), entry.usageNote),
    ];
  }

  /** `word` makes the icon-only check of a list row, named after that word. */
  function knownButton(entry, { target = !entry.learned, label = '覚えた', kind = 'learned', shortcut = '', word = '' } = {}) {
    return h(
      'button',
      {
        type: 'button',
        class: word ? 'vx-check' : `button status-button status-${kind}`,
        'aria-label': word ? `覚えた: ${word}` : null,
        title: word ? '覚えた' : null,
        // "Again" is an action, not a state: every new word would otherwise look chosen.
        'aria-pressed': kind === 'learned' ? String(Boolean(entry.learned)) : null,
        'aria-disabled': saving.has(entry.id) ? 'true' : null,
        'data-focus-key': `${kind}:${entry.id}`,
        onclick: () => setLearned(entry.id, target),
      },
      icon(kind === 'learned' ? 'check' : 'later'),
      !word && label,
      shortcut && h('kbd', { 'aria-hidden': 'true' }, shortcut),
    );
  }

  async function setLearned(id, learned) {
    const entry = byId(id);
    if (!entry || saving.has(id) || Boolean(entry.learned) === learned) return;
    saving.add(id);
    renderBody();
    try {
      const saved = await saveVocabularyLearned(id, learned);
      if (store.vocabulary) {
        store.vocabulary = store.vocabulary.map((item) => (item.id === id ? { ...item, learned: saved.learned } : item));
      }
      // Success shows in the row itself, so it is announced without a popup.
      announcer.textContent = saved.learned ? '「覚えた」にチェックしました' : '「これから」に戻しました';
    } catch (error) {
      if (!isDestroyed) context.notify(error.message, 'error');
    }
    saving.delete(id);
    if (isDestroyed || !store.vocabulary) return;
    renderSummary();
    renderBody();
  }

  function rowText(entry, name, isPrimary) {
    if (!entry[name]) {
      return h('span', { class: 'vx-pending' }, entry.usageNote ? '用法メモ参照' : '訳の補完待ち（原文のみ）');
    }
    return h(
      'span',
      { class: isPrimary ? 'vx-primary' : 'vx-secondary', lang: name === 'english' ? 'en' : 'ja' },
      entry[name],
      entry.translationGenerated === name && aiBadge('AI補足'),
    );
  }

  function toggleNotes(id) {
    if (!openNotes.delete(id)) openNotes.add(id);
    renderBody();
  }

  /** One dictionary line: both languages, then small controls for notes and the check. */
  function wordRow(entry) {
    const names = primaryLanguage === 'english' ? ['english', 'japanese'] : ['japanese', 'english'];
    const word = entry[names[0]] || entry[names[1]];
    const hasNotes = Boolean(entry.note || entry.usageNote);
    const isOpen = hasNotes && openNotes.has(entry.id);
    const panelId = `vx-notes-${entry.id}`;
    return h(
      'li',
      { class: `vx-row${entry.learned ? ' is-known' : ''}` },
      h(
        'p',
        { class: 'vx-pair' },
        names.map((name, index) => [index > 0 && ' ', rowText(entry, name, index === 0)]),
      ),
      hasNotes &&
        h(
          'button',
          {
            type: 'button',
            class: 'vx-notes-toggle',
            'aria-expanded': String(isOpen),
            'aria-controls': panelId,
            'aria-label': `メモ: ${word}`,
            title: 'メモ',
            'data-focus-key': `notes:${entry.id}`,
            onclick: () => toggleNotes(entry.id),
          },
          icon('note'),
        ),
      knownButton(entry, { word }),
      hasNotes && h('div', { class: 'vx-notes', id: panelId, hidden: !isOpen }, notes(entry)),
    );
  }

  function pageButton(name, label, step, isDisabled) {
    return h(
      'button',
      {
        type: 'button',
        class: 'button vx-arrow',
        disabled: isDisabled,
        'data-focus-key': `page-${name}`,
        onclick: () => turnPage(step),
      },
      name === 'left' && icon(name),
      h('span', {}, label),
      name === 'right' && icon(name),
    );
  }

  function pager(view) {
    return h(
      'nav',
      { class: 'vx-pager', 'aria-label': 'ページ送り' },
      pageButton('left', '前へ', -1, view.page === 0),
      h(
        'p',
        { class: 'vx-page-position' },
        h('strong', {}, `${formatNumber(view.page + 1)} / ${formatNumber(view.pageCount)}`),
        srOnly('ページ '),
        h('span', {}, `${formatNumber(view.from)}–${formatNumber(view.to)}件目`),
      ),
      pageButton('right', '次へ', 1, view.page === view.pageCount - 1),
    );
  }

  function turnPage(step) {
    const view = paginate(matching(), page);
    const next = paginate(matching(), view.page + step);
    if (next.page === view.page) return;
    page = next.page;
    renderBody();
    announcer.textContent = `${next.page + 1}ページ目、全${next.pageCount}ページ`;
    if (body.getBoundingClientRect().top < 0) body.scrollIntoView({ block: 'start' });
  }

  function renderList(matches) {
    const view = paginate(matches, page);
    page = view.page;
    body.replaceChildren(
      h('ul', { class: 'vx-grid', tabindex: '-1', 'data-focus-fallback': true }, view.items.map(wordRow)),
      pager(view),
    );
  }

  function move(step) {
    const next = moveCard(deck, step);
    if (next === deck) return;
    deck = next;
    renderBody();
    const { front } = currentCard();
    announcer.textContent = `${deck.position + 1}枚目、${front.text}`;
  }

  function flip() {
    deck = flipCard(deck);
    renderBody({ isFlipping: true });
    const { front, back } = currentCard();
    announcer.textContent = (deck.isFlipped ? back : front).text;
  }

  function toggleShuffle() {
    isShuffled = !isShuffled;
    deck = createDeck(matching(), { isShuffled, direction });
    renderBody();
    context.notify(isShuffled ? 'シャッフルして最初のカードに戻りました' : '元の順番に戻しました');
  }

  function cardFace({ entry, front, back }, isFlipping) {
    const shown = deck.isFlipped ? back : front;
    return h(
      'button',
      {
        type: 'button',
        class: `vx-flashcard${deck.isFlipped ? ' is-back' : ''}${isFlipping ? ' is-flipping' : ''}`,
        'aria-pressed': String(deck.isFlipped),
        'data-focus-key': 'card',
        'data-focus-fallback': true,
        onclick: flip,
      },
      h(
        'span',
        { class: 'vx-face-label' },
        deck.isFlipped ? '答え' : '問題',
        ` ・ ${shown.lang === 'en' ? '英語' : '日本語'}`,
        entry.translationGenerated === shown.name && aiBadge('AI補足'),
      ),
      h('span', { class: 'vx-face-text', lang: shown.lang }, shown.text),
      h(
        'span',
        { class: 'vx-source' },
        `調べた向き: ${sourceLabel(entry)}`,
        direction === 'original' && !['en', 'ja', 'both'].includes(entry.sourceLanguage) && '（日→英で出題）',
      ),
      deck.isFlipped
        ? h('span', { class: 'vx-face-notes' }, notes(entry, 'span'))
        : h('span', { class: 'vx-face-hint' }, '押してめくる'),
    );
  }

  function renderCards(matches, isFlipping) {
    deck ??= createDeck(matches, { isShuffled, direction });
    const pending = matches.filter((entry) => !isPracticable(entry)).length;
    const options = h(
      'div',
      { class: 'practice-top' },
      segmented({
        label: '出題の向き',
        value: direction,
        options: [['original', '登録時の向き'], ['ja-en', '日→英'], ['en-ja', '英→日']],
        onchange: (value) => {
          direction = value;
          deck = redirectDeck(deck, store.vocabulary, direction);
          renderBody();
        },
      }),
      h(
        'button',
        { type: 'button', class: 'button', 'aria-pressed': String(isShuffled), 'data-focus-key': 'shuffle', onclick: toggleShuffle },
        icon('shuffle'),
        'シャッフル',
        h('kbd', { 'aria-hidden': 'true' }, 'S'),
      ),
    );
    const pendingNote = pending > 0 && h('p', { class: 'vx-pending' }, `訳の補完待ちの${formatNumber(pending)}件はカードに含めません。`);
    const card = currentCard();
    if (!card) {
      body.replaceChildren(
        h('section', { class: 'card' }, emptyState('練習できるカードがありません', '絞り込みを変えてください。')),
        pendingNote || '',
      );
      return;
    }
    const arrow = (name, label, step, isDisabled) =>
      h(
        'button',
        { type: 'button', class: 'button vx-arrow', disabled: isDisabled, 'data-focus-key': `card-${name}`, onclick: () => move(step) },
        name === 'left' && icon(name),
        label,
        name === 'right' && icon(name),
      );
    const help = (keys, text) => h('span', {}, keys.map((key) => h('kbd', {}, key)), text);
    body.replaceChildren(
      h(
        'section',
        { class: 'practice vx-practice', 'aria-label': '単語カード' },
        options,
        h('p', { class: 'vx-card-position' }, `${formatNumber(deck.position + 1)} / ${formatNumber(deck.ids.length)}`),
        cardFace(card, isFlipping),
        h(
          'div',
          { class: 'practice-controls' },
          arrow('left', '前へ', -1, deck.position === 0),
          h(
            'div',
            { class: 'practice-status' },
            knownButton(card.entry, { target: true, shortcut: 'L' }),
            knownButton(card.entry, { target: false, label: 'もう一度', kind: 'later', shortcut: 'P' }),
          ),
          arrow('right', '次へ', 1, deck.position === deck.ids.length - 1),
        ),
        h(
          'p',
          { class: 'shortcut-help' },
          help(['Space'], 'めくる'),
          help(['←', '→'], '前後のカード'),
          help(['L'], '覚えた'),
          help(['P'], 'もう一度'),
        ),
        pendingNote,
      ),
    );
  }

  function renderMessage(title, text, action) {
    body.replaceChildren(h('section', { class: 'card' }, emptyState(title, text, action)));
  }

  function renderBody({ isFlipping = false } = {}) {
    keepFocus(body, () => {
      if (store.vocabulary.length === 0) {
        count.textContent = '';
        renderMessage('まだ単語がありません', '取り込んだ学習メモが、ここに並びます。');
        return;
      }
      const matches = matching();
      count.textContent = `${formatNumber(matches.length)} / ${formatNumber(store.vocabulary.length)}件`;
      // A running deck stays, even if the last check emptied the filter.
      if (matches.length === 0 && !(mode === 'cards' && deck?.ids.length > 0)) {
        renderMessage(
          '一致する単語がありません',
          '検索語や絞り込みを変えてください。',
          h('button', { type: 'button', class: 'button', onclick: () => applyOutsideFilter(NO_FILTER) }, '条件をクリア'),
        );
      } else if (mode === 'cards') renderCards(matches, isFlipping);
      else renderList(matches);
    });
  }

  function onKeydown(event) {
    if (!isReady || !store.vocabulary?.length) return;
    const within = (selector) => Boolean(event.target.closest?.(selector));
    const action = keyAction(event, {
      mode,
      inField: within('input, select, textarea, [contenteditable], .heatmap-scroll'),
      onControl: within('button, a, summary'),
    });
    if (!action) return;
    const step = action === 'previous' ? -1 : action === 'next' ? 1 : 0;
    if (mode === 'list') {
      event.preventDefault();
      turnPage(step);
      return;
    }
    if (!deck || deck.ids.length === 0) return;
    event.preventDefault();
    if (step !== 0) move(step);
    else if (action === 'flip') flip();
    else if (action === 'shuffle') toggleShuffle();
    else setLearned(cardEntryId(deck.ids[deck.position]), action === 'known');
  }

  async function load() {
    isReady = false;
    body.replaceChildren(h('section', { class: 'card' }, loadingState()));
    try {
      await loadVocabulary();
    } catch (error) {
      if (!isDestroyed) body.replaceChildren(h('section', { class: 'card' }, errorState(error, load)));
      return;
    }
    if (isDestroyed || !store.vocabulary) return;
    isReady = true;
    // A date that no longer exists would leave the list empty with nothing selected.
    if (!store.vocabulary.some((entry) => entry.date === filter.date)) filter.date = '';
    if (deck) deck = reconcileDeck(deck, store.vocabulary, matching(), direction);
    renderSummary();
    renderHeatmap();
    renderToolbar();
    renderStatusSwitch();
    renderBody();
  }

  document.addEventListener('keydown', onKeydown);
  renderModeSwitch();
  renderLanguageSwitch();

  return {
    el,
    update: load,
    refresh: load,
    destroy() {
      isDestroyed = true;
      document.removeEventListener('keydown', onKeydown);
    },
  };
}
