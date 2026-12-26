import { h, icon, srOnly } from '../lib/dom.js';
import { diffWords } from '../lib/diff.js';
import { formatNumber, NO_VALUE } from '../lib/format.js';

export function pageHeader(title, description, ...actions) {
  return h(
    'header',
    { class: 'page-header' },
    h('div', {}, h('h1', { tabindex: '-1' }, title), h('p', { class: 'muted' }, description)),
    actions.length > 0 && h('div', { class: 'page-actions' }, actions),
  );
}

/** `value` null renders as "no data", never as zero. */
export function statCard({ label, value, unit = '', note = '' }) {
  const text = typeof value === 'number' ? formatNumber(value) : value;
  return h(
    'div',
    { class: 'stat' },
    h('dt', {}, label),
    h(
      'dd',
      {},
      value === null
        ? h('span', { class: 'stat-value is-empty' }, h('span', { 'aria-hidden': 'true' }, NO_VALUE), srOnly('データなし'))
        : h('span', { class: 'stat-value' }, text, unit && h('span', { class: 'stat-unit' }, unit)),
      h('span', { class: 'stat-note' }, note),
    ),
  );
}

export function statGrid(cards) {
  return h('dl', { class: 'stat-grid' }, cards.map(statCard));
}

export function coverageBadge(coverage) {
  return coverage === 'partial'
    ? h('span', { class: 'badge badge-warning' }, '一部のみ集計')
    : h('span', { class: 'badge' }, '全件を確認');
}

export function notice(...content) {
  return h('div', { class: 'notice' }, icon('alert'), h('p', {}, content));
}

export function emptyState(title, body, action) {
  return h('div', { class: 'empty' }, h('p', { class: 'empty-title' }, title), h('p', {}, body), action);
}

export function loadingState(text = '読み込み中…') {
  return h('div', { class: 'empty', role: 'status' }, h('p', {}, text));
}

export function errorState(error, retry) {
  return h(
    'div',
    { class: 'empty empty-error', role: 'alert' },
    h('p', { class: 'empty-title' }, '読み込めませんでした'),
    h('p', {}, error.message),
    retry && h('button', { type: 'button', class: 'button', onclick: retry }, '再試行'),
  );
}

export function diffText(original, corrected) {
  return h(
    'p',
    { class: 'diff', lang: 'en' },
    diffWords(original, corrected).map(({ type, text }) => {
      if (type === 'delete') return h('del', {}, h('span', { class: 'sr-only', lang: 'ja' }, '削除 '), text);
      if (type === 'insert') return h('ins', {}, h('span', { class: 'sr-only', lang: 'ja' }, '追加 '), text);
      return text;
    }),
  );
}

export function selectField({ label, value, options, onchange }) {
  return h(
    'label',
    { class: 'field' },
    srOnly(label),
    h(
      'select',
      { class: 'input', value, onchange: (event) => onchange(event.target.value) },
      options.map(([optionValue, text]) => h('option', { value: optionValue }, text)),
    ),
  );
}

export function searchField({ label, value, oninput }) {
  return h(
    'label',
    { class: 'field field-search' },
    srOnly(label),
    h('input', {
      class: 'input',
      type: 'search',
      placeholder: label,
      value,
      autocomplete: 'off',
      spellcheck: 'false',
      'data-search': true,
      oninput: (event) => oninput(event.target.value),
    }),
    h('kbd', { 'aria-hidden': 'true' }, '/'),
  );
}

export function segmented({ label, value, options, onchange }) {
  return h(
    'div',
    { class: 'segmented', role: 'group', 'aria-label': label },
    options.map(([optionValue, text]) =>
      h(
        'button',
        {
          type: 'button',
          'aria-pressed': String(optionValue === value),
          'data-focus-key': `segment-${optionValue}`,
          onclick: () => onchange(optionValue),
        },
        text,
      ),
    ),
  );
}
