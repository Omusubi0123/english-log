// Runs the real views against a fake DOM and a fake API, and presses their buttons.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { ROOT } from '../scripts/build.mjs';
import { installFakeDom } from './fixtures/fake-dom.mjs';
import { store } from '../src/client/lib/store.js';
import { createPhrases } from '../src/client/views/phrases.js';
import { createVocabulary } from '../src/client/views/vocabulary-enhanced.js';

installFakeDom();

const word = (id, values = {}) => ({
  id,
  english: 'rationale',
  japanese: '根拠',
  note: 'メモの本文',
  usageNote: null,
  translationGenerated: null,
  date: '2025-01-15',
  sourceLanguage: 'en',
  learned: false,
  ...values,
});
const phrase = { id: 'p1', english: 'It depends', japanese: '場合によります', category: '日常', status: 'new', dateAdded: '2025-01-15' };

let failure = null;
let notices = [];
const context = { notify: (...args) => notices.push(args), navigate() {} };

mock.method(globalThis, 'fetch', async (url, { method = 'GET', body } = {}) => {
  if (method === 'PATCH') {
    if (failure) return Response.json({ error: { code: failure } }, { status: 409 });
    const id = decodeURIComponent(url.split('/').at(-1));
    const patch = JSON.parse(body);
    return Response.json(url.startsWith('/api/vocabulary') ? { entry: { id, ...patch } } : { phrase: { ...phrase, ...patch } });
  }
  return Response.json(url === '/api/vocabulary' ? { vocabulary: [word('w1')] } : { phrases: [phrase] });
});

beforeEach(() => {
  failure = null;
  notices = [];
  Object.assign(store, { phrases: null, vocabulary: null, days: [], today: '2025-01-15' });
});

const announced = (el) => el.findAll((node) => node.getAttribute('aria-live') === 'polite').map((node) => node.textContent);

async function open(create) {
  const view = create(context);
  view.update({});
  await settle();
  return view.el;
}

test('a word is one row with both languages, note, date, direction and check', async () => {
  const el = await open(createVocabulary);
  const [row] = el.byClass('vx-card');
  for (const text of ['rationale', '根拠', 'メモの本文', '2025年1月15日', '調べた向き: 英→日', '覚えた']) {
    assert.ok(row.textContent.includes(text), text);
  }
  assert.deepEqual(row.children.map((child) => child.className.split(' ')[0]), ['vx-card-main', 'button']);
});

test('checking a word shows no popup and keeps the pressed state and announcement', async () => {
  const el = await open(createVocabulary);
  const button = () => el.byClass('status-learned')[0];
  assert.equal(button().getAttribute('aria-pressed'), 'false');

  for (const [pressed, message] of [['true', '「覚えた」にチェックしました'], ['false', '「これから」に戻しました']]) {
    await button().click();
    await settle();
    assert.equal(button().getAttribute('aria-pressed'), pressed);
    assert.ok(announced(el).includes(message), message);
  }
  assert.deepEqual(notices, []);
});

test('a failed word check is still reported', async () => {
  const el = await open(createVocabulary);
  failure = 'write_conflict';
  await el.byClass('status-learned')[0].click();
  await settle();
  assert.deepEqual(notices, [['同時に別の更新がありました。もう一度お試しください。', 'error']]);
  assert.equal(el.byClass('status-learned')[0].getAttribute('aria-pressed'), 'false');
});

test('phrase checks are quiet on success and reported on failure', async () => {
  const el = await open(createPhrases);
  await el.byClass('status-learned')[0].click();
  await settle();
  assert.equal(el.byClass('status-learned')[0].getAttribute('aria-pressed'), 'true');
  assert.ok(announced(el).includes('「習得済み」にしました'));
  assert.deepEqual(notices, []);

  failure = 'write_conflict';
  await el.byClass('status-later')[0].click();
  await settle();
  assert.equal(notices.length, 1);
  assert.equal(notices[0][1], 'error');
});

test('the word list has two columns, one on small screens, and a 44px check', async () => {
  const css = await readFile(path.join(ROOT, 'src', 'client', 'vocabulary-enhanced.css'), 'utf8');
  assert.match(css, /\.vx-grid \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 780px\)[\s\S]*\.vx-grid \{\s*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /\.vx-card \.status-button \{\s*min-width: 44px;\s*min-height: 44px/);
});
