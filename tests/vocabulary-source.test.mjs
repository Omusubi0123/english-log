// Which language was looked up, the "known" endpoint and tolerant translation answers.
// Synthetic data only; no network and no model.
import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import worker from '../dist/server/index.js';
import { ROOT } from '../scripts/build.mjs';
import { LocalD1 } from '../scripts/local-d1.mjs';
import {
  cardDirection,
  cardEntryId,
  createDeck,
  reconcileDeck,
  redirectDeck,
} from '../src/client/lib/vocabulary-learning.js';
import { runDiscord } from '../src/server/discord.js';
import { translatePending } from '../src/server/translate.js';
import { listVocabulary, parseVocabulary, vocabularyEntries, vocabularyInsert } from '../src/server/vocabulary.js';

const id = (n) => String(100000000000000000n + BigInt(n));
const [GUILD, INFO, REPORT, RANDOM, OWNER] = [1, 2, 3, 4, 5].map(id);
const NOON = Date.parse('2025-01-15T04:00:00Z');
const MINUTE = 60 * 1000;

function message(content, { at = NOON - 60 * MINUTE } = {}) {
  return {
    id: String(BigInt(at - 1420070400000) << 22n),
    type: 0,
    content,
    timestamp: new Date(at).toISOString(),
    author: { id: OWNER },
    mentions: [],
  };
}

let env;
let posts;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  posts = [];
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(url);
    return pathname.endsWith('/messages') ? Response.json([...posts].reverse()) : Response.json({ guild_id: GUILD });
  };
  env = {
    DB: await new LocalD1().applyMigrations(path.join(ROOT, 'dist', 'drizzle')),
    DISCORD_BOT_TOKEN: 'synthetic-token',
    DISCORD_GUILD_ID: GUILD,
    DISCORD_INFO_CHANNEL_ID: INFO,
    DISCORD_REPORT_CHANNEL_ID: REPORT,
    DISCORD_MENTION_CHANNEL_ID: RANDOM,
    DISCORD_OWNER_ID: OWNER,
    DISCORD_MENTIONS_ENABLED: 'false',
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const insert = (item) => vocabularyInsert(env.DB, vocabularyEntries(item, INFO, 'Asia/Singapore').entries, 'now').run();
const directions = async () =>
  (await listVocabulary(env.DB)).map((row) => [row.english, row.japanese, row.sourceLanguage]).sort();

test('the left side, or the only side, is the language that was looked up', () => {
  const { pairs } = parseVocabulary(
    [
      '- rationale：根拠',
      '- 根回し：groundwork',
      '- permit（動詞）：許可する',
      '- hold off',
      '- 念のため',
      '- 断り方：',
      '  - 丁寧な場合：I am afraid I cannot',
      '  - I will pass：今回は遠慮します',
      '- a：b：曖昧な行',
    ].join('\n'),
  );
  assert.deepEqual(
    pairs.map((pair) => pair.sourceLanguage),
    ['en', 'ja', 'en', 'en', 'ja', 'en', 'en', 'unknown'],
  );
});

test('a pair written both ways is marked both, keeping the first date and the check', async () => {
  const older = message('- rationale：根拠', { at: NOON - 48 * 60 * MINUTE });
  await insert(message('- 根拠：rationale\n- look into：調査する\n- 調査する：look into'));
  await env.DB.prepare('UPDATE vocabulary SET learned = 1').run();
  await insert(older);
  await insert(older);
  const rows = await listVocabulary(env.DB);
  assert.deepEqual(
    rows.map((row) => [row.english, row.sourceLanguage, row.date, row.learned]),
    [
      ['look into', 'both', '2025-01-15', true],
      ['rationale', 'both', '2025-01-13', true],
    ],
  );
});

test('rereading for v3 fills directions once, also where the pair now reads differently', async () => {
  posts = [message('- rationale：根拠\n- 念のため：just in case')];
  await runDiscord(env, { now: NOON });
  // As left by the earlier parser: no direction, and one row stored under another reading.
  await env.DB.prepare("UPDATE vocabulary SET source_language = 'unknown', learned = 1").run();
  await env.DB.prepare("UPDATE vocabulary SET english = 'edited', pair_key = 'old' WHERE line_index = 1").run();
  await env.DB.prepare("INSERT INTO discord_state VALUES (?, '1')").bind(`reparsed_v2:${INFO}`).run();
  await env.DB.prepare("INSERT INTO discord_state VALUES ('reported_date', '2025-01-14') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run();

  const result = await runDiscord(env, { now: NOON + MINUTE, manual: true, reparse: true });
  assert.equal(result.reparseStarted, true);
  assert.equal(result.vocabulary.added, 0);
  assert.deepEqual(await directions(), [
    ['edited', '念のため', 'ja'],
    ['rationale', '根拠', 'en'],
  ]);
  assert.ok((await listVocabulary(env.DB)).every((row) => row.learned));
  const reported = await env.DB.prepare("SELECT value FROM discord_state WHERE key = 'reported_date'").first();
  assert.equal(reported.value, '2025-01-14');
  const again = await runDiscord(env, { now: NOON + 2 * MINUTE, manual: true, reparse: true });
  assert.equal(again.reparseStarted, false);
});

test('the check is saved through a same-origin PATCH only', async () => {
  await insert(message('- hold off'));
  const [{ id: wordId }] = await listVocabulary(env.DB);
  const patch = (target, body, headers = {}) =>
    worker.fetch(
      new Request(`https://log.example.test/api/vocabulary/${target}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', ...headers },
        body,
      }),
      env,
      {},
    );
  const code = async (response) => (await response.json()).error.code;
  const target = encodeURIComponent(wordId);

  const saved = await patch(target, '{"learned":true}', { 'sec-fetch-site': 'same-origin' });
  assert.deepEqual(await saved.json(), { entry: { id: wordId, learned: true } });
  assert.equal((await listVocabulary(env.DB))[0].learned, true);
  assert.equal(await code(await patch(target, '{"learned":false}', { 'sec-fetch-site': 'cross-site' })), 'cross_origin');
  assert.equal(await code(await patch(target, '{"learned":false}', { origin: 'https://other.example' })), 'cross_origin');
  assert.equal(await code(await patch('%E0%A4', '{"learned":false}')), 'invalid_id');
  assert.equal(await code(await patch(target, '{"learned":0}')), 'invalid_payload');
  assert.equal(await code(await patch('missing', '{"learned":true}')), 'vocabulary_not_found');
  assert.equal((await listVocabulary(env.DB))[0].learned, true);
});

test('partial, wrapped and string-numbered answers keep what is valid', async () => {
  await insert(message('- alpha\n- bravo\n- charlie'));
  env.DISCORD_VOCAB_AI_ENABLED = 'true';
  const inputs = [];
  const answers = [
    'Here it is:\n```json\n[{"id":"1","kind":"translation","text":"一"},{"id":2,"kind":"translation","text":"two"}]\n```',
    { items: [{ id: '1', kind: 'translation', text: '二' }] },
  ];
  env.AI = {
    run: async (model, input) => {
      inputs.push(input);
      return { choices: [{ message: { content: answers.shift() } }] };
    },
  };
  assert.deepEqual(await translatePending(env, NOON), { translated: 1, failed: 2 });
  assert.deepEqual(inputs[0].response_format, { type: 'json_object' });
  assert.equal(inputs[0].store, false);
  assert.deepEqual(await translatePending(env, NOON + 10 * MINUTE), { translated: 1, failed: 1 });
  assert.equal((await listVocabulary(env.DB)).filter((row) => row.japanese).length, 2);
});

test('a model that refuses the optional fields is asked without them afterwards', async () => {
  await insert(message('- alpha'));
  env.DISCORD_VOCAB_AI_ENABLED = 'true';
  const inputs = [];
  env.AI = {
    run: async (model, input) => {
      inputs.push(input);
      if (input.response_format) throw new Error('AiError: 5006: unexpected property');
      return { response: '{"items":[{"id":1,"kind":"translation","text":"一"}]}' };
    },
  };
  assert.deepEqual(await translatePending(env, NOON), { translated: 0, failed: 1 });
  assert.deepEqual(await translatePending(env, NOON + 10 * MINUTE), { translated: 1, failed: 0 });
  assert.equal('store' in inputs[1], false);
});

test('practice follows the direction looked up, with two cards for both', () => {
  const word = (key, sourceLanguage) => ({ id: key, english: 'e', japanese: 'j', sourceLanguage });
  const words = [word('a', 'en'), word('b', 'ja'), word('c', 'both'), word('d', 'unknown')];
  const deck = createDeck(words);
  const sides = deck.ids.map((key) => {
    const entry = words.find((item) => item.id === cardEntryId(key));
    return [entry.id, cardDirection(key, entry, 'original')];
  });
  assert.deepEqual(sides, [['a', 'en-ja'], ['b', 'ja-en'], ['c', 'en-ja'], ['c', 'ja-en'], ['d', 'ja-en']]);
  const onSecond = { ...deck, position: 3 };
  assert.deepEqual(reconcileDeck(onSecond, words, words), onSecond);
  const fixed = redirectDeck(onSecond, words, 'ja-en');
  assert.deepEqual(fixed, { ids: ['a', 'b', 'c', 'd'], position: 2, isFlipped: false });
  assert.equal(cardDirection('a', words[0], 'ja-en'), 'ja-en');
  assert.equal(redirectDeck(fixed, words, 'original').ids.length, 5);
});
