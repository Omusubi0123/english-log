// Parser v2, missing translations, rereading and the Gateway start endpoint. Synthetic data only.
import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import worker from '../dist/server/index.js';
import { ROOT } from '../scripts/build.mjs';
import { LocalD1 } from '../scripts/local-d1.mjs';
import { filterVocabulary } from '../src/client/lib/vocabulary.js';
import { discordStatus, runDiscord, validateDiscordSync } from '../src/server/discord.js';
import { translatePending } from '../src/server/translate.js';
import { listVocabulary, parseVocabulary, vocabularyEntries, vocabularyInsert } from '../src/server/vocabulary.js';

const id = (n) => String(100000000000000000n + BigInt(n));
const [GUILD, INFO, REPORT, RANDOM, OWNER] = [1, 2, 3, 4, 5].map(id);
const NOON = Date.parse('2025-01-15T04:00:00Z');
const NIGHT = Date.parse('2025-01-15T14:00:00Z');
const MINUTE = 60 * 1000;

function message(content, { at = NOON - 60 * MINUTE, n = 0 } = {}) {
  return {
    id: String((BigInt(at - 1420070400000) << 22n) + BigInt(n)),
    type: 0,
    content,
    timestamp: new Date(at).toISOString(),
    author: { id: OWNER },
    mentions: [],
  };
}

let env;
let posts;
let sent;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  posts = [];
  sent = [];
  globalThis.fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (!pathname.endsWith('/messages')) return Response.json({ guild_id: GUILD });
    if (init.method === 'POST') {
      sent.push(JSON.parse(init.body));
      return Response.json({ id: id(900) });
    }
    const before = searchParams.get('before');
    const newest = [...posts].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
    const page = before === null ? newest : newest.filter((item) => BigInt(item.id) < BigInt(before));
    return Response.json(page.slice(0, Number(searchParams.get('limit'))));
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

const read = (...lines) =>
  parseVocabulary(lines.join('\n')).pairs.map(({ english, japanese, note }) => [english, japanese, note]);
const insert = (item) => vocabularyInsert(env.DB, vocabularyEntries(item, INFO, 'Asia/Singapore').entries, 'now').run();

/** A fake model that records its input and answers every item with `reply(item)`. */
function fakeModel(reply = (item) => ({ kind: 'translation', text: item.target === 'ja' ? '訳' : 'translated' })) {
  const calls = [];
  env.DISCORD_VOCAB_AI_ENABLED = 'true';
  env.AI = {
    run: async (model, input) => {
      calls.push({ model, input });
      const { items } = JSON.parse(input.messages[1].content);
      return { response: JSON.stringify({ items: items.map((item) => ({ id: item.id, ...reply(item) })) }) };
    },
  };
  return calls;
}

test('strips emphasis and keeps wrong examples only as notes', () => {
  assert.deepEqual(
    read(
      '- AをBに移す：move A **into** B （× move A to B）',
      '- 右側に置く：place it **on** the right',
      '- 合流する：merge *into* the lane × merge to the lane',
      '- 相談する：discuss it',
      '  - ❌ discuss about it',
    ),
    [
      ['move A into B', 'AをBに移す', '× move A to B'],
      ['place it on the right', '右側に置く', null],
      ['merge into the lane', '合流する', '× merge to the lane'],
      ['discuss it', '相談する', '❌ discuss about it'],
    ],
  );
  assert.deepEqual(read('× explain me', '- NG: marry with her'), []);
  assert.deepEqual(read('- 3 × 4：three times four'), [['3 × 4：three times four', '', null]]);
});

test('keeps annotations, variants and one-language or ambiguous lines', () => {
  assert.deepEqual(
    read(
      '- permit（動詞）：許可する',
      '- 魅力：charm（外見） / appeal（魅力）',
      '- hold off',
      '- 念のため：',
      'as far as I know',
      '根回し',
      '- affectは動詞、effectは名詞',
      '- x^2：x squared',
      '- 注意：caution',
      '- https://example.test',
      '# Heading',
      '```',
      '- code',
      '```',
    ),
    [
      ['permit', '許可する', 'permit（動詞）'],
      ['charm / appeal', '魅力', 'charm（外見） / appeal（魅力）'],
      ['hold off', '', null],
      ['', '念のため', null],
      ['as far as I know', '', null],
      ['', '根回し', null],
      ['', 'affectは動詞、effectは名詞', null],
      ['x^2：x squared', '', null],
      ['caution', '注意', null],
    ],
  );
});

test('registers each indented child and omits the heading', () => {
  const { pairs, superseded } = parseVocabulary(
    [
      '- 断り方：how to decline',
      '  - 丁寧な場合：I am afraid I cannot',
      '  - I will pass',
      '  - 今回は遠慮します',
      '- 使い分け：',
      '    - 場合A：phrase A',
      '    - 場合B：phrase B',
    ].join('\n'),
  );
  assert.deepEqual(
    pairs.map(({ english, japanese, note, lineIndex }) => [english, japanese, note, lineIndex]),
    [
      ['I am afraid I cannot', '', '場合の区別: 丁寧な場合 / 見出し: 断り方：how to decline', 1],
      ['I will pass', '', '見出し: 断り方：how to decline', 2],
      ['', '今回は遠慮します', '見出し: 断り方：how to decline', 3],
      ['phrase A', '', '場合の区別: 場合A / 見出し: 使い分け', 5],
      ['phrase B', '', '場合の区別: 場合B / 見出し: 使い分け', 6],
    ],
  );
  assert.deepEqual(superseded, [{ english: 'how to decline', japanese: '断り方', lineIndex: 0 }]);
});

test('translates one bounded batch, sends only the term and note, and keeps the source', async () => {
  await insert(message(['- complete：完全な', ...Array.from({ length: 11 }, (_, n) => `- term ${n}`)].join('\n')));
  const calls = fakeModel();
  assert.deepEqual(await translatePending(env, NOON), { translated: 5, failed: 0 });
  assert.equal(calls[0].model, '@cf/zai-org/glm-4.7-flash');
  const { items } = JSON.parse(calls[0].input.messages[1].content);
  assert.deepEqual(Object.keys(items[0]).sort(), ['id', 'target', 'text']);
  assert.doesNotMatch(calls[0].input.messages[1].content, new RegExp(`complete|完全|${INFO}`));
  assert.deepEqual(await translatePending(env, NOON), { translated: 5, failed: 0 });
  assert.deepEqual(await translatePending(env, NOON), { translated: 1, failed: 0 });
  assert.equal(await translatePending(env, NOON), null);
  const rows = await listVocabulary(env.DB);
  const filled = rows.filter((row) => row.translationGenerated === 'japanese');
  assert.equal(filled.length, 11);
  assert.ok(filled.every((row) => row.english.startsWith('term ') && row.japanese === '訳'));
});

test('rejects invalid answers, backs off and retries; usage remarks are labelled separately', async () => {
  await insert(message('- hold off\n- 念のため\n- affectは動詞'));
  const calls = fakeModel(() => ({ kind: 'translation', text: 'https://bad.example' }));
  assert.deepEqual(await translatePending(env, NOON), { translated: 0, failed: 3 });
  assert.equal(await translatePending(env, NOON + MINUTE), null);
  env.AI.run = async () => {
    throw new Error('rate limited');
  };
  assert.deepEqual(await translatePending(env, NOON + 6 * MINUTE), { translated: 0, failed: 3 });
  assert.equal(await translatePending(env, NOON + 7 * MINUTE), null);
  assert.equal(calls.length, 1);

  fakeModel((item) =>
    item.text.startsWith('affect')
      ? { kind: 'usage', text: '品詞の違いのメモ' }
      : { kind: 'translation', text: item.target === 'ja' ? '延期する' : 'just in case' },
  );
  assert.deepEqual(await translatePending(env, NOON + 60 * MINUTE), { translated: 3, failed: 0 });
  const rows = await listVocabulary(env.DB);
  assert.deepEqual(
    rows.map((row) => [row.english, row.japanese, row.usageNote]),
    [
      ['hold off', '延期する', null],
      ['just in case', '念のため', null],
      ['', 'affectは動詞', '品詞の違いのメモ'],
    ],
  );
  assert.equal(filterVocabulary(rows, { query: '品詞' }).length, 1);
});

test('stops at the daily call limit', async () => {
  await insert(message('- hold off'));
  const calls = fakeModel();
  await env.DB.prepare("INSERT INTO discord_state VALUES ('vocab_ai_calls:2025-01-15', '40')").run();
  assert.equal(await translatePending(env, NOON), null);
  assert.equal(calls.length, 0);
});

test('the daily report waits for translations, or states how many are missing', async () => {
  await runDiscord(env, { now: NOON });
  posts = [message(Array.from({ length: 12 }, (_, n) => `- term ${n}`).join('\n'), { at: NOON + MINUTE })];
  fakeModel();
  assert.equal((await runDiscord(env, { now: NIGHT })).reported, false);
  assert.equal((await runDiscord(env, { now: NIGHT + MINUTE })).reported, false);
  assert.equal((await runDiscord(env, { now: NIGHT + 2 * MINUTE })).reported, true);
  assert.match(sent[0].content, /登録が完了/);

  delete env.DISCORD_VOCAB_AI_ENABLED;
  posts.push(message('- later', { at: NIGHT + MINUTE }));
  assert.equal((await runDiscord(env, { now: NIGHT + 24 * 60 * MINUTE })).reported, true);
  assert.match(sent[1].content, /補完待ちが1件/);
  assert.doesNotMatch(sent[1].content, /完了/);
});

test('rereads history once without duplicates, fills notes and hides only old heading rows', async () => {
  const heading = message('- 断り方：how to decline\n  - I will pass', { at: NOON - 120 * MINUTE });
  const noted = message('- permit：許可する\n  - ※フォーマル');
  posts = [heading, noted];
  await runDiscord(env, { now: NOON });
  // What the first parser left behind: the heading as a row, and no note.
  const columns = 'id, pair_key, english, japanese, posted_date, posted_at, channel_id, message_id, line_index, created_at';
  await env.DB.prepare(`INSERT INTO vocabulary (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(`${INFO}:${heading.id}:0`, 'how to decline\n断り方', 'how to decline', '断り方', '2025-01-15', heading.timestamp, INFO, heading.id, 0, 'v1')
    .run();
  await env.DB.prepare('UPDATE vocabulary SET note = NULL').run();
  await env.DB.prepare("UPDATE discord_state SET value = '7' WHERE key = 'skipped_total'").run();

  const snapshot = async () => (await listVocabulary(env.DB)).map((row) => [row.id, row.english, row.note, row.date]);
  const result = await runDiscord(env, { now: NOON + MINUTE, manual: true, reparse: true });
  assert.deepEqual([result.reparseStarted, result.vocabulary.added, result.vocabulary.complete], [true, 0, true]);
  const rows = await snapshot();
  assert.deepEqual(
    rows.map(([, english, note]) => [english, note]),
    [
      ['permit', '※フォーマル'],
      ['I will pass', '見出し: 断り方：how to decline'],
    ],
  );
  const stored = await env.DB.prepare('SELECT COUNT(*) AS count FROM vocabulary').first();
  assert.equal(stored.count, 3, 'hidden, not deleted');

  const again = await runDiscord(env, { now: NOON + 2 * MINUTE, manual: true, reparse: true });
  assert.equal(again.reparseStarted, false);
  assert.deepEqual(await snapshot(), rows);
  const status = await discordStatus(env);
  assert.deepEqual(status.vocabulary, {
    backfillComplete: true,
    total: 2,
    skippedLines: 0,
    pendingTranslations: 1,
    reparsing: false,
  });
  assert.throws(() => validateDiscordSync({ reparse: 'yes' }), { code: 'invalid_payload' });
});

test('the Gateway start endpoint needs a verified owner', async () => {
  const request = (headers = {}) =>
    worker.fetch(
      new Request('https://log.example.test/api/discord/gateway/start', { method: 'POST', headers }),
      env,
      {},
    );
  assert.equal((await request()).status, 503);
  const asked = [];
  env.DISCORD_GATEWAY_ENABLED = 'true';
  env.DISCORD_GATEWAY = {
    getByName: () => ({
      fetch: async (url) => {
        asked.push(url);
        return Response.json({ status: 'connecting', connected: false, botId: OWNER });
      },
    }),
  };
  assert.equal((await (await request()).json()).error.code, 'discord_requires_access');
  env.AUTH_MODE = 'cloudflare-access';
  assert.notEqual((await request()).status, 200);
  assert.equal(asked.length, 0);
});
