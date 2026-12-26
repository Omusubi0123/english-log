import { pageHeader } from '../components/common.js';
import { h } from '../lib/dom.js';
import { formatDate, formatNumber } from '../lib/format.js';
import { parseImport } from '../lib/import.js';
import { loadPhrases, saveDaily, savePhraseStatus, store } from '../lib/store.js';

const EXAMPLE = `{
  "date": "2025-01-15",
  "wordCount": 120,
  "reviewedMessages": 8,
  "correctedMessages": 1,
  "summary": "冠詞の抜けが1件ありました。",
  "coverage": "complete",
  "corrections": [{
    "id": "2025-01-15-001",
    "original": "I opened issue.",
    "corrected": "I opened an issue.",
    "reason": "数えられる単数名詞には冠詞が必要です。",
    "category": "冠詞"
  }],
  "phrases": [{
    "id": "2025-01-15-p001",
    "japanese": "念のため確認させてください",
    "english": "Just to double-check",
    "category": "確認"
  }]
}`;

export function createData(context) {
  let prepared = null;
  let isBusy = false;

  const input = h('textarea', {
    class: 'input import-input',
    id: 'import-json',
    rows: 10,
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-describedby': 'import-help',
    oninput: reset,
  });
  const file = h('input', { type: 'file', id: 'import-file', accept: 'application/json,.json', class: 'sr-only', onchange: readFile });
  const review = h('button', { type: 'button', class: 'button', onclick: prepare }, '内容を確認');
  const result = h('div', { class: 'import-result', 'aria-live': 'polite' });

  const el = h(
    'div',
    { class: 'page page-narrow' },
    pageHeader('データ', '記録の取り込みと書き出しを行います。'),
    h(
      'div',
      { class: 'stack' },
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'card-header' }, h('h2', {}, '取り込み')),
        h(
          'div',
          { class: 'card-body stack-small' },
          h(
            'p',
            { class: 'muted', id: 'import-help' },
            '1日分のJSON、その配列、または書き出したファイルに対応しています。同じ日付の記録は新しい内容に置き換わります。フレーズの学習状況は消えません。',
          ),
          h('label', { class: 'input-label', for: 'import-json' }, '日次データ（JSON）'),
          input,
          h('div', { class: 'button-row' }, review, h('span', { class: 'file-field' }, file, h('label', { class: 'button', for: 'import-file' }, 'ファイルを選ぶ'))),
          result,
        ),
      ),
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'card-header' }, h('h2', {}, '書き出し')),
        h(
          'div',
          { class: 'card-body stack-small' },
          h('p', { class: 'muted' }, 'すべての記録とフレーズを1つのJSONファイルに保存します。個人的な文章が含まれるため、保管場所に注意してください。'),
          h('div', { class: 'button-row' }, h('a', { class: 'button', href: '/api/export', download: '' }, 'JSONを書き出す')),
        ),
      ),
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'card-header' }, h('h2', {}, '自動更新用のAPI')),
        h(
          'div',
          { class: 'card-body stack-small' },
          h('p', {}, h('code', {}, 'POST /api/daily'), ' に、次の形式で1日分を送信します。同じ内容を繰り返し送っても重複しません。'),
          h('pre', { tabindex: '0', 'aria-label': '送信データの例' }, h('code', {}, EXAMPLE)),
        ),
      ),
    ),
  );

  function reset() {
    prepared = null;
    result.replaceChildren();
  }

  function setBusy(value) {
    isBusy = value;
    input.disabled = value;
    file.disabled = value;
    review.disabled = value;
  }

  async function readFile() {
    const [selected] = file.files;
    file.value = '';
    if (!selected || isBusy) return;
    reset();
    try {
      input.value = await selected.text();
    } catch {
      showError('ファイルを読み取れませんでした。');
      return;
    }
    prepare();
  }

  function showError(message, details = []) {
    result.replaceChildren(
      h(
        'div',
        { class: 'result result-error' },
        h('p', {}, message),
        details.length > 0 &&
          h('ul', { lang: 'en' }, details.map((item) => h('li', {}, h('code', {}, item.path), ` ${item.message}`))),
      ),
    );
  }

  function prepare() {
    if (isBusy) return;
    try {
      prepared = parseImport(input.value);
    } catch (error) {
      prepared = null;
      showError(error.message);
      return;
    }
    const { days } = prepared;
    const replaced = days.filter((day) => store.byDate.has(day.date)).length;
    const period = days.length === 1 ? formatDate(days[0].date) : `${formatDate(days[0].date)} 〜 ${formatDate(days.at(-1).date)}`;
    result.replaceChildren(
      h(
        'div',
        { class: 'result' },
        h('p', {}, h('strong', {}, `${formatNumber(days.length)}日分`), `（${period}）`),
        h('p', { class: 'muted' }, replaced > 0 ? `新規 ${days.length - replaced}日、置き換え ${replaced}日` : 'すべて新しい日付です。'),
        h('div', { class: 'button-row' }, h('button', { type: 'button', class: 'button button-primary', onclick: run }, '取り込む')),
      ),
    );
  }

  async function run() {
    if (!prepared || isBusy) return;
    const { days, statuses } = prepared;
    setBusy(true);
    let saved = 0;
    let failure = null;
    let failedAt = '';
    try {
      for (const day of days) {
        failedAt = `${day.date} の保存`;
        result.replaceChildren(h('div', { class: 'result' }, h('p', {}, `保存中… ${saved} / ${days.length}日`)));
        await saveDaily(day);
        saved += 1;
      }
      failedAt = '学習状況の復元';
      if (statuses.length > 0) await restoreStatuses(statuses);
    } catch (error) {
      failure = error;
    }
    try {
      await context.reload();
    } catch (error) {
      if (!failure) {
        failure = error;
        failedAt = '保存後の再読み込み';
      }
    }
    setBusy(false);
    prepared = null;

    if (failure) {
      showError(`${failedAt}で止まりました。${failure.message}（${saved} / ${days.length}日を保存済み）`, failure.details);
      return;
    }
    input.value = '';
    result.replaceChildren(
      h(
        'div',
        { class: 'result result-success' },
        h('p', {}, `${formatNumber(saved)}日分を保存しました。`),
        h('div', { class: 'button-row' }, h('a', { class: 'button', href: `#/journal?date=${days.at(-1).date}` }, '日誌で見る')),
      ),
    );
  }

  async function restoreStatuses(statuses) {
    store.phrases = null;
    const phrases = new Map((await loadPhrases()).map((phrase) => [phrase.english, phrase]));
    for (const { english, status } of statuses) {
      const phrase = phrases.get(english);
      if (phrase && phrase.status !== status) await savePhraseStatus(phrase.id, status);
    }
  }

  return { el, update() {} };
}
