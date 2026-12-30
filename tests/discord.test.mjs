// Discord and vocabulary checks against the built Worker, with a fake Discord and synthetic
// posts and identifiers. No network is used.
import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import worker from '../dist/server/index.js';
import { ROOT } from '../scripts/build.mjs';
import { LocalD1 } from '../scripts/local-d1.mjs';
import { filterVocabulary, groupByDate, vocabularyDates } from '../src/client/lib/vocabulary.js';
import { runDiscord } from '../src/server/discord.js';
import { listVocabulary, parseVocabulary, vocabularyEntries, vocabularyInsert } from '../src/server/vocabulary.js';

const id = (n) => String(100000000000000000n + BigInt(n));
const [GUILD, INFO, REPORT, RANDOM, OWNER, BOT, OTHER] = [1, 2, 3, 4, 5, 6, 7].map(id);
// 12:00 and 22:00 in Singapore on 2025-01-15.
const NOON = Date.parse('2025-01-15T04:00:00Z');
const NIGHT = Date.parse('2025-01-15T14:00:00Z');
const MINUTE = 60 * 1000;

/** A message id that sorts by its posting time, like a real snowflake. */
const snowflake = (ms, n = 0) => String((BigInt(ms - 1420070400000) << 22n) + BigInt(n));

function message(content, { at = NOON - 60 * MINUTE, n = 0, author = OWNER, bot = false, mention = false } = {}) {
  return {
    id: snowflake(at, n),
    type: 0,
    content,
    timestamp: new Date(at).toISOString(),
    author: { id: author, bot },
    mentions: mention ? [{ id: BOT }] : [],
    attachments: [],
    embeds: [],
  };
}

let env;
let discord;
const realFetch = globalThis.fetch;

function fakeDiscord() {
  const fake = { channels: { [INFO]: [], [REPORT]: [], [RANDOM]: [] }, sent: [], calls: [], fail: null, guild: GUILD };
  fake.fetch = async (url, init) => {
    const { pathname, searchParams, origin } = new URL(url);
    fake.calls.push({ pathname, init, search: searchParams.toString() });
    assert.equal(origin, 'https://discord.com');
    assert.equal(init.redirect, 'manual');
    const forced = fake.fail?.(pathname, init);
    if (forced) return forced;
    const route = pathname.replace('/api/v10', '');
    if (route === '/users/@me') return Response.json({ id: BOT });
    const [, channel, rest, messageId] = /^\/channels\/(\d+)(\/messages)?(?:\/(\d+))?$/.exec(route);
    assert.ok(channel in fake.channels, 'only configured channels are requested');
    if (!rest) return Response.json({ guild_id: fake.guild });
    if (init.method === 'POST') {
      fake.sent.push({ channel, ...JSON.parse(init.body) });
      return Response.json({ id: id(900 + fake.sent.length) });
    }
    const all = [...fake.channels[channel]].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    if (messageId) {
      const found = all.find((item) => item.id === messageId);
      return found ? Response.json(found) : new Response('{}', { status: 404 });
    }
    const limit = Number(searchParams.get('limit'));
    const after = searchParams.get('after');
    const before = searchParams.get('before');
    if (before !== null) return Response.json(all.filter((item) => BigInt(item.id) < BigInt(before)).slice(-limit).reverse());
    // Like Discord: the page next to `after`, or the latest one, newest first.
    const page = after === null ? all.slice(-limit) : all.filter((item) => BigInt(item.id) > BigInt(after)).slice(0, limit);
    return Response.json(page.reverse());
  };
  return fake;
}

beforeEach(async () => {
  discord = fakeDiscord();
  globalThis.fetch = discord.fetch;
  env = {
    DB: await new LocalD1().applyMigrations(path.join(ROOT, 'dist', 'drizzle')),
    DISCORD_BOT_TOKEN: 'synthetic-token',
    DISCORD_GUILD_ID: GUILD,
    DISCORD_INFO_CHANNEL_ID: INFO,
    DISCORD_REPORT_CHANNEL_ID: REPORT,
    DISCORD_MENTION_CHANNEL_ID: RANDOM,
    DISCORD_OWNER_ID: OWNER,
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const tick = (now, options) => runDiscord(env, { now, ...options });
const stored = () => listVocabulary(env.DB);
const reports = () => discord.sent.filter((item) => item.channel === REPORT);
const replies = () => discord.sent.filter((item) => item.channel !== REPORT);

test('parses pairs in either order and keeps doubtful lines untranslated', () => {
  const content = [
    '- rationale：根拠',
    '- look into：〜を調査する',
    '- これは当然だ：This is natural.',
    '・互いに足を引っ張り合う: hold each other back',
    '* 10:00開始の会議：the 10:00 meeting',
    '',
    'ふつうの文章です。',
    '- english only: nothing',
    '- 日本語：にほんご',
    '- a: b：あ：い',
    '- 参考：https://example.test',
    '今日は会議があった。結論: we agreed to wait.',
    '```',
    '- code：コード',
    '```',
  ].join('\n');
  const { pairs, skipped } = parseVocabulary(content);
  assert.deepEqual(
    pairs.map(({ english, japanese, lineIndex }) => [english, japanese, lineIndex]),
    [
      ['rationale', '根拠', 0],
      ['look into', '〜を調査する', 1],
      ['This is natural.', 'これは当然だ', 2],
      ['hold each other back', '互いに足を引っ張り合う', 3],
      ['the 10:00 meeting', '10:00開始の会議', 4],
      ['', 'ふつうの文章です。', 6],
      ['english only: nothing', '', 7],
      ['', '日本語：にほんご', 8],
      ['', 'a: b：あ：い', 9],
    ],
  );
  // The link and the sentence of prose.
  assert.equal(skipped, 2);
});

test('dates posts in Singapore and keeps the earliest date of a repeated pair', async () => {
  const late = message('- rationale：根拠', { at: Date.parse('2025-01-15T15:59:00Z') });
  const after = message('- Rationale：根拠', { at: Date.parse('2025-01-15T16:00:00Z') });
  const entries = (item) => vocabularyEntries(item, INFO, 'Asia/Singapore').entries;
  assert.equal(entries(late)[0].date, '2025-01-15');
  assert.equal(entries(after)[0].date, '2025-01-16');

  for (const item of [after, late, after, late]) await vocabularyInsert(env.DB, entries(item), 'now').run();
  const rows = await stored();
  assert.deepEqual(rows.map((row) => [row.date, row.messageId, row.lineIndex]), [['2025-01-15', late.id, 0]]);
});

test('backfills more than one page quietly, from the owner only', async () => {
  discord.channels[INFO] = [
    ...Array.from({ length: 120 }, (_, n) => message(`- word ${n}：単語${n}`, { n })),
    message('- intruder：他人', { n: 500, author: OTHER }),
    message('- robot：ボット', { n: 501, bot: true }),
  ];
  const results = [];
  for (let minute = 0; minute < 3; minute += 1) results.push((await tick(NIGHT + minute * MINUTE)).vocabulary);
  assert.deepEqual(results.map(({ added, complete }) => [added, complete]), [[48, false], [50, false], [22, true]]);
  assert.equal((await stored()).length, 120);
  assert.equal(discord.sent.length, 0);
  assert.equal((await tick(NIGHT + 3 * MINUTE)).vocabulary, null);
});

test('after 22:00 imports the rest of the day and reports once', async () => {
  discord.channels[INFO] = [message('- old：古い', { at: NOON - 48 * 60 * MINUTE })];
  await tick(NOON);
  discord.channels[INFO].push(message('- new：新しい\n- https://example.test',{ at: NOON + MINUTE }));

  assert.equal((await tick(NIGHT - MINUTE)).vocabulary, null);
  const result = await tick(NIGHT);
  assert.deepEqual([result.vocabulary.added, result.reported], [1, true]);
  await tick(NIGHT + MINUTE);
  assert.equal(reports().length, 1);
  const [report] = reports();
  assert.match(report.content, /2025-01-15.*\n.*この日の投稿: 1件 \/ .*追加: 1件 \/ .*行: 1件ゼニ$/);
  assert.doesNotMatch(report.content, /new|新しい/);
  assert.deepEqual(report.allowed_mentions, { parse: [] });
  assert.equal(report.enforce_nonce, true);
});

test('a failed report is retried with the same nonce and counts', async () => {
  await tick(NOON);
  discord.channels[INFO].push(message('- new：新しい', { at: NOON + MINUTE }));
  discord.fail = (pathname, init) => init.method === 'POST' && new Response('{}', { status: 500 });
  const failed = await tick(NIGHT);
  assert.deepEqual([failed.reported, failed.errors], [false, ['discord_http_500']]);
  discord.fail = null;
  await tick(NIGHT + MINUTE);
  assert.equal(reports().length, 0, 'backs off');
  await tick(NIGHT + 6 * MINUTE);
  assert.equal(reports().length, 1);
  assert.equal(reports()[0].nonce, 'vocab-2025-01-15');
  assert.match(reports()[0].content, /追加: 1件/);
});

test('an outage is caught up from the cursor on the next run', async () => {
  await tick(NOON);
  discord.channels[INFO].push(message('- missed：見逃した', { at: NIGHT - MINUTE }));
  await tick(NIGHT + 12 * 60 * MINUTE);
  assert.deepEqual((await stored()).map((row) => row.date), ['2025-01-15']);
  assert.equal(reports().length, 1);
});

test('empty message text does not advance the import', async () => {
  discord.channels[INFO] = [message('')];
  const result = await tick(NOON);
  assert.deepEqual(result.errors, ['discord_content_unavailable']);
  discord.channels[INFO] = [message('- fixed：直った')];
  await tick(NOON + MINUTE);
  assert.equal((await stored()).length, 1);
});

test('a rate limit stops all requests until it has passed', async () => {
  discord.fail = () => Response.json({ retry_after: 120 }, { status: 429 });
  assert.equal((await tick(NOON)).status, 'rate_limited');
  assert.equal(discord.calls.length, 1);
  assert.equal((await tick(NOON + MINUTE)).status, 'rate_limited');
  assert.equal(discord.calls.length, 1);
  discord.fail = null;
  assert.equal((await tick(NOON + 3 * MINUTE)).status, 'ok');
});

test('a channel outside the configured server is never read', async () => {
  discord.guild = OTHER;
  const result = await tick(NOON);
  assert.ok(result.errors.includes('discord_wrong_guild'));
  assert.ok(discord.calls.every(({ pathname }) => !pathname.endsWith('/messages')));
});

test('partial or invalid configuration fails closed, and no token means off', async () => {
  delete env.DISCORD_OWNER_ID;
  await assert.rejects(tick(NOON), { code: 'discord_misconfigured' });
  delete env.DISCORD_BOT_TOKEN;
  assert.deepEqual(await tick(NOON), { status: 'disabled' });
  assert.equal(discord.calls.length, 0);
});

test('answers a recent owner mention once and ignores everyone else', async () => {
  const asked = message(`<@${BOT}> What does rationale mean?`, { mention: true });
  discord.channels[RANDOM] = [
    asked,
    message(`<@${BOT}> old`, { at: NOON - 25 * 60 * MINUTE, mention: true }),
    message(`<@${BOT}> other`, { n: 1, author: OTHER, mention: true }),
    message('no mention', { n: 2 }),
  ];
  for (let minute = 0; minute < 3; minute += 1) await tick(NOON + minute * MINUTE);
  assert.equal(replies().length, 1);
  const [reply] = replies();
  assert.equal(reply.message_reference.message_id, asked.id);
  assert.deepEqual(reply.allowed_mentions, { parse: [], replied_user: false });
  assert.equal(reply.nonce, `r${asked.id}`);
  assert.match(reply.content, /AI回答を利用できません/);

  discord.channels[RANDOM].push(message(`<@${BOT}> again`, { at: NOON + 3 * MINUTE, mention: true }));
  await tick(NOON + 4 * MINUTE);
  assert.equal(replies().length, 2);
});

test('mention replies can be turned off without stopping the import', async () => {
  env.DISCORD_MENTIONS_ENABLED = 'false';
  discord.channels[RANDOM] = [message(`<@${BOT}> hello`, { mention: true })];
  discord.channels[INFO] = [message('- still：まだ')];
  await tick(NOON);
  assert.equal(discord.sent.length, 0);
  assert.equal((await stored()).length, 1);
});

test('the model sees only the question, and a failed reply is retried without a new call', async () => {
  const inputs = [];
  env.DISCORD_AI_ENABLED = 'true';
  env.AI = {
    run: async (model, input) => {
      inputs.push({ model, input });
      return { response: 'A reason. @everyone <@123>' };
    },
  };
  discord.channels[RANDOM] = [
    message('unrelated PRIVATE-MARKER'),
    message(`<@${BOT}> What is rationale?`, { n: 1, mention: true }),
  ];
  discord.fail = (pathname, init) => init.method === 'POST' && new Response('{}', { status: 500 });
  assert.equal((await tick(NOON)).replied, 0);
  discord.fail = null;
  assert.equal((await tick(NOON + 2 * MINUTE)).replied, 1);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].input.messages[1].content, 'What is rationale?');
  assert.equal(inputs[0].input.max_tokens, 300);
  assert.doesNotMatch(JSON.stringify(inputs), /PRIVATE-MARKER|synthetic-token/);
  assert.equal(replies()[0].content, 'A reason. @\u200beveryone ');
  assert.equal((await env.DB.prepare('SELECT answer FROM discord_replies').first()).answer, null);
});

test('the model is called at most 20 times a day', async () => {
  let calls = 0;
  env.DISCORD_AI_ENABLED = 'true';
  env.AI = { run: async () => ({ response: `answer ${(calls += 1)}` }) };
  discord.channels[RANDOM] = Array.from({ length: 22 }, (_, n) => message(`<@${BOT}> q${n}`, { n, mention: true }));
  for (let minute = 0; minute < 22; minute += 1) await tick(NOON + minute * MINUTE);
  assert.equal(replies().length, 22);
  assert.equal(calls, 20);
});

test('the sync endpoint needs a verified owner and can answer an older mention', async () => {
  const ORIGIN = 'https://log.example.test';
  const TEAM = 'synthetic-team.cloudflareaccess.com';
  const AUDIENCE = 'b2'.repeat(32);
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const pair = await crypto.subtle.generateKey(
    { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  );
  const { n, e } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const seconds = Math.floor(Date.now() / 1000);
  const input = `${encode({ alg: 'RS256', kid: 'k' })}.${encode({ iss: `https://${TEAM}`, aud: AUDIENCE, exp: seconds + 600 })}`;
  const signature = await crypto.subtle.sign(algorithm, pair.privateKey, Buffer.from(input));
  const token = `${input}.${Buffer.from(signature).toString('base64url')}`;
  globalThis.fetch = async (url, init) =>
    url.startsWith(`https://${TEAM}/`)
      ? Response.json({ keys: [{ kid: 'k', kty: 'RSA', n, e }] })
      : discord.fetch(url, init);

  const post = (body, headers = {}) =>
    worker.fetch(
      new Request(`${ORIGIN}/api/discord/sync`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
      env,
      {},
    );

  assert.equal((await (await post({})).json()).error.code, 'discord_requires_access');
  Object.assign(env, { AUTH_MODE: 'cloudflare-access', ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUDIENCE, APP_ORIGIN: ORIGIN });
  assert.equal((await post({})).status, 401);
  const auth = { 'cf-access-jwt-assertion': token };
  assert.equal((await post({}, { ...auth, origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ messageId: 'x' }, auth)).status, 400);
  assert.equal(discord.calls.length, 0);

  const old = message(`<@${BOT}> an older question`, { at: Date.now() - 72 * 60 * MINUTE, mention: true });
  discord.channels[RANDOM] = [old];
  discord.channels[INFO] = [message('- synced：同期した', { at: Date.now() - MINUTE })];
  const result = await (await post({ messageId: old.id }, auth)).json();
  assert.deepEqual([result.ok, result.replied, result.vocabulary.added, result.reported], [true, 1, 1, false]);
  assert.equal(replies()[0].message_reference.message_id, old.id);
  assert.equal((await (await post({ messageId: old.id }, auth)).json()).replied, 0);

  const asked = [];
  env.DISCORD_GATEWAY_ENABLED = 'true';
  env.DISCORD_GATEWAY = {
    getByName: () => ({
      fetch: async (url) => {
        asked.push(url);
        return Response.json({ status: 'waiting', connected: false, botId: BOT });
      },
    }),
  };
  const status = (headers) => worker.fetch(new Request(`${ORIGIN}/api/discord/status`, { headers }), env, {});
  assert.equal((await status({})).status, 401);
  const text = await (await status(auth)).text();
  const body = JSON.parse(text);
  assert.deepEqual(body.vocabulary, {
    backfillComplete: true,
    total: 1,
    skippedLines: 0,
    pendingTranslations: 0,
    reparsing: false,
  });
  assert.deepEqual([body.lastReportDate, body.gateway.status, body.gateway.connected], [null, 'waiting', false]);
  assert.deepEqual(asked, ['https://internal/state']);
  assert.ok([BOT, GUILD, INFO, OWNER, 'synthetic-token'].every((secret) => !text.includes(secret)));
  delete env.AUTH_MODE;
  assert.equal((await status(auth)).status, 503);
});

test('parses the supplied list, unbulleted, numbered and bold pairs, and skips prose', () => {
  const read = (content) => parseVocabulary(content).pairs.map(({ english, japanese }) => [english, japanese]);
  const expected = [
    ['rationale', '根拠'],
    ['look into', '〜を調査する'],
    ['This is natural.', 'これは当然だ'],
    ['hold each other back', '互いに足を引っ張り合う'],
  ];
  const lines = ['rationale：根拠', 'look into：〜を調査する', 'これは当然だ：This is natural.', '互いに足を引っ張り合う：hold each other back'];
  for (const mark of [() => '- ', () => '', (n) => `${n + 1}. `]) {
    assert.deepEqual(read(lines.map((line, n) => mark(n) + line).join('\n')), expected);
  }
  assert.deepEqual(read('**rationale**：根拠\n- **look into：〜を調査する**'), expected.slice(0, 2));
  const prose = [
    'https://example.test：参考',
    'メモ：call Bob',
    '> quoted：引用',
    '# Heading：見出し',
    '昨日の件ですが: I think we should talk about it again with everyone on the team next week',
    'それはいい。次: next',
  ];
  assert.deepEqual(read(prose.join('\n')), []);
  // A stray marker is dropped, and a short Japanese-only note is kept for translation.
  assert.deepEqual(read('half **bold：太字\n会議は10:00からです'), [
    ['half bold', '太字'],
    ['', '会議は10:00からです'],
  ]);
});

test('a daily import longer than a page misses nothing and reports only when complete', async () => {
  env.APP_ORIGIN = 'https://log.example.test';
  discord.channels[INFO] = [message('- old：古い', { at: NOON - 48 * 60 * MINUTE })];
  await tick(NOON);
  discord.channels[INFO].push(
    ...Array.from({ length: 120 }, (_, n) => message(`- word ${n}：単語${n}\n- https://example.test`, { at: NOON + MINUTE, n })),
  );
  for (let minute = 0; minute < 2; minute += 1) {
    const result = await tick(NIGHT + minute * MINUTE);
    assert.deepEqual([result.vocabulary.complete, result.reported], [false, false]);
  }
  // Posted while the pass is under way: left for the next pass, not lost.
  discord.channels[INFO].push(message('- later：後で', { at: NIGHT + MINUTE }));
  assert.equal((await tick(NIGHT + 2 * MINUTE)).reported, true);
  assert.equal((await stored()).length, 121);
  assert.match(reports()[0].content, /追加: 120件 \/ .*行: 120件ゼニ\nhttps:\/\/log\.example\.test\/#\/vocabulary$/);
  await tick(NIGHT + 24 * 60 * MINUTE);
  assert.equal((await stored()).length, 122);
  assert.match(reports()[1].content, /追加: 1件 \/ .*行: 0件/);
});

test('a pass begun before 22:00 is not reported until a later pass has looked again', async () => {
  await tick(NOON);
  discord.channels[INFO] = Array.from({ length: 60 }, (_, n) => message(`- word ${n}：単語${n}`, { at: NOON, n }));
  await tick(NOON + MINUTE, { manual: true });
  discord.channels[INFO].push(message('- evening：夕方', { at: NIGHT - MINUTE }));
  assert.equal((await tick(NIGHT)).reported, false);
  assert.equal((await tick(NIGHT + MINUTE)).reported, true);
  assert.equal((await stored()).length, 61);
});

test('a failed write moves neither the cursor nor the counts', async () => {
  discord.channels[INFO] = [message('- one：一\n- https://example.test')];
  const batch = env.DB.batch.bind(env.DB);
  env.DB.batch = async (statements) => {
    if (statements.length > 2) throw new Error('synthetic failure');
    return batch(statements);
  };
  assert.equal((await tick(NOON)).status, 'error');
  env.DB.batch = batch;
  assert.equal((await tick(NOON + MINUTE)).vocabulary.added, 1);
  const total = await env.DB.prepare("SELECT value FROM discord_state WHERE key = 'skipped_total'").first();
  assert.equal(total.value, '1');
});

test('in Gateway mode only a named mention is answered and no channel is swept', async () => {
  env.DISCORD_GATEWAY_ENABLED = 'true';
  const asked = message(`<@${BOT}> first`, { mention: true });
  discord.channels[RANDOM] = [asked, message(`<@${BOT}> second`, { n: 1, mention: true })];
  await tick(NOON);
  await tick(NOON + MINUTE, { manual: true });
  assert.equal(discord.sent.length, 0);
  assert.ok(discord.calls.every(({ pathname }) => !pathname.includes(RANDOM)));
  assert.equal((await tick(NOON + 2 * MINUTE, { manual: true, messageId: asked.id })).replied, 1);
  assert.deepEqual(replies().map((item) => item.message_reference.message_id), [asked.id]);
});

test('cron starts the one Gateway object only when enabled, even if the import fails', async () => {
  const calls = [];
  env.DISCORD_GATEWAY = { getByName: (name) => ({ fetch: async (url) => calls.push([name, url]) }) };
  delete env.DISCORD_OWNER_ID;
  const realError = console.error;
  console.error = () => {};
  try {
    await worker.scheduled({}, env, {});
    assert.equal(calls.length, 0);
    env.DISCORD_GATEWAY_ENABLED = 'true';
    await worker.scheduled({}, env, {});
    env.DISCORD_GUILD_ID = 'x';
    await worker.scheduled({}, env, {});
  } finally {
    console.error = realError;
  }
  assert.deepEqual(calls, [['discord-gateway', 'https://internal/start']]);
});

test('vocabulary is served and exported without touching phrases', async () => {
  delete env.DISCORD_BOT_TOKEN;
  const entries = vocabularyEntries(message('- look into：調査する'), INFO, 'Asia/Singapore').entries;
  await vocabularyInsert(env.DB, entries, 'now').run();
  const get = async (pathname) => (await worker.fetch(new Request(`https://log.example.test${pathname}`), env, {})).json();
  assert.equal((await get('/api/vocabulary')).vocabulary[0].english, 'look into');
  assert.equal((await get('/api/export')).vocabulary.length, 1);
  assert.deepEqual((await get('/api/phrases')).phrases, []);
});

test('the scheduled handler logs codes only', async () => {
  const logged = [];
  const realError = console.error;
  console.error = (line) => logged.push(line);
  try {
    discord.fail = () => new Response('PRIVATE-MARKER', { status: 403 });
    await worker.scheduled({}, env, {});
  } finally {
    console.error = realError;
  }
  assert.ok(logged.length > 0);
  assert.doesNotMatch(logged.join(), /PRIVATE-MARKER|synthetic-token|\d{17}/);
});

test('the vocabulary page renders stored text as text and narrows as you search', async () => {
  class FakeNode {
    constructor(tag) {
      Object.assign(this, { tag, children: [], attributes: {}, listeners: {}, text: '', style: {}, dataset: {} });
    }
    contains() {
      return false;
    }
    querySelector() {
      return null;
    }
    append(...items) {
      this.children.push(...items);
    }
    replaceChildren(...items) {
      this.children = items;
      this.text = '';
    }
    setAttribute(name, value) {
      this.attributes[name] = value;
    }
    addEventListener(name, listener) {
      this.listeners[name] = listener;
    }
    set textContent(value) {
      this.children = [];
      this.text = value;
    }
    get textContent() {
      return this.text + this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join('');
    }
  }
  const all = (node, found = []) => {
    found.push(node);
    for (const child of node.children) if (typeof child !== 'string') all(child, found);
    return found;
  };
  globalThis.Node = FakeNode;
  globalThis.document = {
    createElement: (tag) => new FakeNode(tag),
    createElementNS: (_, tag) => new FakeNode(tag),
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.requestAnimationFrame = () => {};
  try {
    const { createVocabulary } = await import('../src/client/views/vocabulary-enhanced.js');
    globalThis.fetch = async (url) => {
      assert.equal(url, '/api/vocabulary');
      return Response.json({
        vocabulary: [
          { id: 'a', english: '<img src=x>', japanese: '画像', date: '2025-01-15', sourceLanguage: 'ja' },
          { id: 'b', english: 'rationale', japanese: '根拠', date: '2025-01-14', sourceLanguage: 'en' },
        ],
      });
    };
    const view = createVocabulary({ notify() {} });
    view.update();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.match(view.el.textContent, /<img src=x> 画像.*rationale 根拠/);
    assert.doesNotMatch(view.el.textContent, /調べた向き/);
    assert.ok(all(view.el).every((node) => node.tag !== 'img'));
    const search = all(view.el).find((node) => node.tag === 'input');
    search.listeners.input({ target: { value: '根拠' } });
    assert.doesNotMatch(view.el.textContent, /画像/);
    assert.match(view.el.textContent, /1 \/ 2件.*rationale/);
    view.destroy();
  } finally {
    delete globalThis.requestAnimationFrame;
    delete globalThis.Node;
    delete globalThis.document;
  }
});

test('the view searches both languages, filters by date and groups newest first', async () => {
  const entries = [
    { english: 'Look into', japanese: '調査する', date: '2025-01-15' },
    { english: 'rationale', japanese: '根拠', date: '2025-01-14' },
  ];
  assert.deepEqual(filterVocabulary(entries, { query: 'LOOK' }), [entries[0]]);
  assert.deepEqual(filterVocabulary(entries, { query: '根拠' }), [entries[1]]);
  assert.deepEqual(filterVocabulary(entries, { date: '2025-01-14' }), [entries[1]]);
  assert.deepEqual(vocabularyDates(entries), [['2025-01-15', 1], ['2025-01-14', 1]]);
  assert.equal(groupByDate(entries).length, 2);
});
