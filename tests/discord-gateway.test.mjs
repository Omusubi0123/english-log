// Synthetic Gateway and REST traffic only: no network, credentials or real message data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DiscordGateway } from '../src/server/discord-gateway.js';

const GUILD = '100000000000000001';
const BOT = '200000000000000002';
const MEMBER = '300000000000000003';
const CHANNEL = '400000000000000004';
const RESUME_URL = 'wss://gateway-us-east1-b.discord.gg';

class FakeSocket {
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.listeners = {};
    this.closedWith = null;
  }
  addEventListener(type, listener) {
    this.listeners[type] = listener;
  }
  send(text) {
    this.sent.push(JSON.parse(text));
  }
  close(code) {
    this.closedWith = code;
  }
  receive(payload) {
    this.listeners.message({ data: JSON.stringify(payload) });
  }
  serverClose(code) {
    this.listeners.close({ code });
  }
}

function createStorage() {
  const data = new Map();
  return {
    data,
    alarm: null,
    async get(key) {
      return structuredClone(data.get(key));
    },
    async put(key, value) {
      data.set(key, structuredClone(value));
    },
    async setAlarm(time) {
      this.alarm = time;
    },
    async deleteAlarm() {
      this.alarm = null;
    },
  };
}

// History reads are answered separately, so that `requests` keeps only what the bot sends.
function createHarness({ env = {}, storage = createStorage(), responses = [], history = () => Response.json([]) } = {}) {
  const harness = {
    storage,
    clock: Date.UTC(2026, 0, 1),
    sockets: [],
    requests: [],
    reads: [],
    aiCalls: [],
    timers: new Map(),
    nextTimer: 1,
  };
  harness.env = {
    DISCORD_BOT_TOKEN: 'synthetic-token',
    DISCORD_GUILD_ID: GUILD,
    DISCORD_GATEWAY_ENABLED: 'true',
    DISCORD_AI_ENABLED: 'true',
    AI: {
      async run(model, input) {
        harness.aiCalls.push({ model, input });
        return { response: 'テストの返事だゼニ' };
      },
    },
    ...env,
  };
  harness.gateway = new DiscordGateway({ storage }, harness.env, {
    now: () => harness.clock,
    random: () => 0.5,
    connect: (url) => {
      const socket = new FakeSocket(url);
      harness.sockets.push(socket);
      return socket;
    },
    fetch: async (url, init) => {
      if (init.method === 'GET') {
        harness.reads.push({ url, init });
        return history();
      }
      harness.requests.push({ url, init, body: init.body && JSON.parse(init.body) });
      return responses.shift()?.() ?? new Response(null, { status: 204 });
    },
    setTimeout: (callback, ms) => {
      const id = harness.nextTimer++;
      // Short REST waits run at once and move the clock; long timers are fired by the test.
      if (ms > 0 && ms <= 5_000) {
        harness.clock += ms;
        queueMicrotask(callback);
      } else {
        harness.timers.set(id, { callback, ms });
      }
      return id;
    },
    clearTimeout: (id) => harness.timers.delete(id),
  });
  Object.defineProperty(harness, 'socket', { get: () => harness.sockets.at(-1) });

  harness.call = async (path) => (await harness.gateway.fetch(new Request(`https://internal${path}`))).json();
  harness.settle = async () => {
    for (let i = 0; i < 3; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      await harness.gateway.queue;
    }
  };
  harness.connect = async () => {
    await harness.call('/start');
    harness.socket.receive({ op: 10, d: { heartbeat_interval: 41_250 } });
    harness.socket.receive({
      op: 0,
      t: 'READY',
      s: 1,
      d: { session_id: 'session-1', resume_gateway_url: RESUME_URL, user: { id: BOT } },
    });
    await harness.settle();
  };
  harness.deliver = async (overrides = {}, s = 2) => {
    harness.socket.receive({ op: 0, t: 'MESSAGE_CREATE', s, d: message(overrides) });
    await harness.settle();
  };
  harness.fireTimer = async (ms) => {
    const [id, timer] = [...harness.timers].find(([, value]) => value.ms === ms) ?? [];
    assert.ok(timer, `no timer of ${ms} ms`);
    harness.timers.delete(id);
    timer.callback();
    await harness.settle();
  };
  return harness;
}

let sequence = 0;
function message(overrides = {}) {
  sequence += 1;
  return {
    id: String(500000000000000000n + BigInt(sequence)),
    type: 0,
    guild_id: GUILD,
    channel_id: CHANNEL,
    author: { id: MEMBER, username: 'synthetic-member' },
    content: `<@${BOT}> hello there`,
    mentions: [{ id: BOT }],
    ...overrides,
  };
}

const reply = { type: 19, content: 'ありがとう！', mentions: [], referenced_message: { author: { id: BOT }, content: 'earlier' } };
const asked = (call) => JSON.parse(call.input.messages[1].content);
const past = (id, content, author = MEMBER, extra = {}) => ({
  id: String(id),
  channel_id: CHANNEL,
  author: { id: author, username: 'synthetic-name' },
  content,
  ...extra,
});

test('identifies with the required intents on the fixed gateway', async () => {
  const h = createHarness();
  await h.connect();
  assert.equal(h.socket.url, 'wss://gateway.discord.gg/?v=10&encoding=json');
  const identify = h.socket.sent.find((payload) => payload.op === 2);
  assert.equal(identify.d.intents, 33281);
  assert.equal((await h.call('/state')).status, 'ready');
  assert.equal(h.sockets.length, 1);
});

test('answers a mention from another member in the same channel', async () => {
  const h = createHarness();
  await h.connect();
  const channel = '400000000000000099';
  await h.deliver({ channel_id: channel, content: `<@!${BOT}> ask <@${MEMBER}> something` });

  assert.equal(h.requests.length, 1);
  const [{ url, init, body }] = h.requests;
  assert.equal(url, `https://discord.com/api/v10/channels/${channel}/messages`);
  assert.equal(init.redirect, 'manual');
  assert.deepEqual(body.allowed_mentions, { parse: [], replied_user: false });
  assert.equal(body.message_reference.channel_id, channel);
  assert.equal(body.message_reference.guild_id, GUILD);
  assert.equal(body.nonce, body.message_reference.message_id);
  assert.equal(body.enforce_nonce, true);
  assert.ok(body.content.endsWith('ゼニ'));

  const [{ model, input }] = h.aiCalls;
  assert.equal(model, '@cf/meta/llama-3.1-8b-instruct-fast');
  assert.equal(input.max_tokens, 300);
  assert.equal(input.tools, undefined);
  assert.equal(input.messages.length, 2);
  assert.equal(asked(h.aiCalls[0]).current_message.text.replace(/\s+/g, ' '), 'ask something');
});

test('ignores other servers, DMs, bots, self, unrelated and system messages', async () => {
  const h = createHarness();
  await h.connect();
  await h.deliver({ guild_id: '900000000000000009' });
  await h.deliver({ guild_id: undefined });
  await h.deliver({ author: { id: MEMBER, bot: true } });
  await h.deliver({ author: { id: BOT } });
  await h.deliver({ webhook_id: '1' });
  await h.deliver({ type: 6 });
  await h.deliver({ content: 'private chatter', mentions: [] });
  await h.deliver({ content: 'for someone else', mentions: [{ id: MEMBER }] });
  await h.deliver({ ...reply, referenced_message: { author: { id: MEMBER } } });

  assert.equal(h.requests.length, 0);
  assert.equal(h.reads.length, 0);
  assert.equal(h.aiCalls.length, 0);
  assert.equal(h.storage.data.has('dedup'), false);
});

test('tells acknowledgements from questions and requests', async () => {
  const h = createHarness();
  await h.connect();
  const simple = ['', '👍🏽', '🙏✨', '<:turtle:123456789012345678>', '了解です、ありがとうございます！', 'OK thanks!', `<@${BOT}> ありがとう`];
  for (const content of simple) await h.deliver({ ...reply, content });
  assert.equal(h.requests.filter(({ init }) => init.method === 'PUT').length, simple.length);
  assert.equal(h.aiCalls.length, 0);
  assert.equal(h.reads.length, 0);

  const substantive = ['これはどういう意味', 'もっと例文を教えて', 'ありがとう、過去形も教えて', 'OK?', 'thanks, one more example'];
  for (const content of substantive) await h.deliver({ ...reply, content });
  assert.deepEqual(h.aiCalls.map((call) => asked(call).current_message.text), substantive);
});

test('answers an unpinged reply in the same channel as a direct reply', async () => {
  const h = createHarness();
  await h.connect();
  await h.deliver({ ...reply, content: 'この表現の使い方を教えて' });
  const [{ url, init, body }] = h.requests;
  assert.equal(init.method, 'POST');
  assert.equal(url, `https://discord.com/api/v10/channels/${CHANNEL}/messages`);
  assert.equal(body.message_reference.channel_id, CHANNEL);
  assert.deepEqual(body.allowed_mentions, { parse: [], replied_user: false });
});

test('sends the preceding conversation of the same channel as labelled, ordered context', async () => {
  const h = createHarness({
    env: { DISCORD_CONTEXT_LIMIT: '50' },
    history: () =>
      Response.json([
        past(400003, `<@${MEMBER}> id 123456789012345678`, '700000000000000007'),
        past(400002, 'my earlier line'),
        past(400001, 'bot line', BOT),
        past(400004, 'another channel', MEMBER, { channel_id: '400000000000000099' }),
        past('999999999999999999', 'newer than the question'),
      ]),
  });
  await h.connect();
  await h.deliver({ ...reply, content: 'それはなぜ', referenced_message: past(100000, 'old bot post', BOT) });

  const [{ url, init }] = h.reads;
  const id = h.requests[0].body.message_reference.message_id;
  assert.equal(url, `https://discord.com/api/v10/channels/${CHANNEL}/messages?before=${id}&limit=10`);
  assert.equal(init.redirect, 'manual');
  assert.deepEqual(asked(h.aiCalls[0]), {
    previous_conversation: [
      { author: 'bot', text: 'old bot post', replied_to: true },
      { author: 'bot', text: 'bot line' },
      { author: 'current speaker', text: 'my earlier line' },
      { author: 'other', text: 'id [id]' },
    ],
    current_message: { author: 'current speaker', text: 'それはなぜ' },
  });
  assert.doesNotMatch(h.aiCalls[0].input.messages[1].content, /synthetic-name|\d{17}/);
  assert.doesNotMatch(JSON.stringify([...h.storage.data]), /old bot post|bot line|my earlier line|それはなぜ/);

  h.env.DISCORD_CONTEXT_LIMIT = '3';
  await h.deliver();
  assert.match(h.reads[1].url, /limit=3$/);
  h.env.DISCORD_CONTEXT_LIMIT = '0';
  await h.deliver();
  assert.equal(h.reads.length, 2);
});

test('caps each context message and the total, keeping the reply target and the newest', async () => {
  const h = createHarness({
    history: () => Response.json(Array.from({ length: 10 }, (_, i) => past(400000 + i, `${i}${'あ'.repeat(500)}`))),
  });
  await h.connect();
  await h.deliver({ ...reply, content: '続きを教えて', referenced_message: past(100000, 'x'.repeat(500), BOT) });
  const context = asked(h.aiCalls[0]).previous_conversation;
  assert.ok(context.every(({ text }) => Array.from(text).length <= 300));
  assert.equal(context.reduce((sum, { text }) => sum + Array.from(text).length, 0), 3000);
  assert.equal(context.length, 10);
  assert.equal(context[0].replied_to, true);
  assert.deepEqual(context.slice(1).map(({ text }) => text[0]), [...'123456789']);
});

test('answers with the reply target when the history cannot be read', async () => {
  const failures = [
    () => new Response(null, { status: 403 }),
    () => Response.json({ retry_after: 60 }, { status: 429 }),
    () => {
      throw new Error('synthetic failure');
    },
  ];
  for (const history of failures) {
    const h = createHarness({ history });
    await h.connect();
    await h.deliver({ ...reply, content: 'どういうこと', referenced_message: past(100000, 'earlier', BOT) });
    assert.equal(h.reads.length, 1);
    assert.equal(h.requests.length, 1);
    assert.deepEqual(asked(h.aiCalls[0]).previous_conversation, [{ author: 'bot', text: 'earlier', replied_to: true }]);
  }

  const unauthorized = createHarness({ history: () => new Response(null, { status: 401 }) });
  await unauthorized.connect();
  await unauthorized.deliver();
  assert.equal(unauthorized.requests.length, 0);
  assert.equal(unauthorized.aiCalls.length, 0);
  assert.equal((await unauthorized.call('/state')).status, 'halted');
});

test('reacts with a turtle to a simple acknowledgement, with or without a ping', async () => {
  const h = createHarness();
  await h.connect();
  await h.deliver(reply);
  await h.deliver({ ...reply, mentions: [{ id: BOT }] });

  assert.equal(h.requests.length, 2);
  for (const { url, init } of h.requests) {
    assert.equal(init.method, 'PUT');
    assert.match(url, new RegExp(`/channels/${CHANNEL}/messages/\\d+/reactions/%F0%9F%90%A2/@me$`));
  }
  assert.equal(h.aiCalls.length, 0);
});

test('greets an empty mention and acknowledges honestly without AI', async () => {
  const h = createHarness({ env: { DISCORD_AI_ENABLED: 'false' } });
  await h.connect();
  await h.deliver({ content: `<@${BOT}>` });
  await h.deliver();
  assert.match(h.requests[0].body.content, /こんにちは/);
  assert.match(h.requests[1].body.content, /回答ができない/);
  assert.equal(h.aiCalls.length, 0);
});

test('limits prompt length, AI calls per day and models', async () => {
  const h = createHarness({ env: { DISCORD_AI_DAILY_LIMIT: '2', DISCORD_AI_MODEL: '@cf/other/paid-model' } });
  await h.connect();
  await h.deliver({ content: `<@${BOT}> ${'あ'.repeat(3000)}` });
  await h.deliver();
  await h.deliver();
  assert.equal(h.aiCalls.length, 2);
  assert.equal(Array.from(asked(h.aiCalls[0]).current_message.text).length, 1200);
  assert.ok(h.aiCalls.every(({ model }) => model === '@cf/meta/llama-3.1-8b-instruct-fast'));
  assert.match(h.requests[2].body.content, /回答ができない/);

  h.clock += 24 * 60 * 60 * 1000;
  await h.deliver();
  assert.equal(h.aiCalls.length, 3);

  const raised = createHarness({ env: { DISCORD_AI_DAILY_LIMIT: '500' } });
  await raised.connect();
  for (let i = 0; i < 22; i += 1) await raised.deliver();
  assert.equal(raised.aiCalls.length, 20);
});

test('reads the chat completion shape and falls back when AI fails', async () => {
  let calls = 0;
  const h = createHarness({
    env: {
      DISCORD_AI_MODEL: '@cf/zai-org/glm-4.7-flash',
      AI: {
        async run() {
          calls += 1;
          if (calls > 1) throw new Error('synthetic failure');
          return { choices: [{ message: { content: 'やあ' } }] };
        },
      },
    },
  });
  await h.connect();
  await h.deliver();
  await h.deliver();
  assert.equal(h.requests[0].body.content, 'やあ ゼニ');
  assert.match(h.requests[1].body.content, /回答ができない/);
});

test('handles a message once, also after eviction, and stores no text', async () => {
  const h = createHarness();
  await h.connect();
  const id = '600000000000000006';
  h.socket.receive({ op: 0, t: 'MESSAGE_CREATE', s: 2, d: message({ id }) });
  h.socket.receive({ op: 0, t: 'MESSAGE_CREATE', s: 3, d: message({ id }) });
  await h.settle();
  assert.equal(h.requests.length, 1);
  await h.fireTimer(20_625);

  const next = createHarness({ storage: h.storage });
  await next.call('/start');
  assert.equal(next.socket.url, `${RESUME_URL}/?v=10&encoding=json`);
  next.socket.receive({ op: 10, d: { heartbeat_interval: 41_250 } });
  assert.deepEqual(next.socket.sent[0], { op: 6, d: { token: 'synthetic-token', session_id: 'session-1', seq: 3 } });
  next.socket.receive({ op: 0, t: 'RESUMED', s: 4, d: {} });
  await next.deliver({ id }, 5);
  assert.equal(next.requests.length, 0);

  const stored = JSON.stringify([...h.storage.data]);
  assert.doesNotMatch(stored, /hello there|synthetic-member|synthetic-token|テストの返事/);
});

test('heartbeats, and reconnects when an ACK is missing', async () => {
  const h = createHarness();
  await h.connect();
  const first = h.socket;
  await h.fireTimer(20_625);
  assert.deepEqual(first.sent.at(-1), { op: 1, d: 1 });
  first.receive({ op: 11 });
  await h.fireTimer(41_250);
  await h.fireTimer(41_250);
  assert.equal(first.closedWith, 4900);
  assert.equal(h.sockets.length, 1);
  assert.ok(h.storage.alarm > h.clock);

  await h.call('/start');
  assert.equal(h.sockets.length, 1, 'no connection before the backoff ends');
  h.clock = h.storage.alarm;
  await h.gateway.alarm();
  assert.equal(h.sockets.length, 2);
});

test('backs off further on repeated failures', async () => {
  const h = createHarness();
  await h.call('/start');
  const delays = [];
  for (let i = 0; i < 4; i += 1) {
    h.socket.serverClose(1006);
    await h.settle();
    delays.push(h.storage.alarm - h.clock);
    h.clock = h.storage.alarm;
    await h.gateway.alarm();
  }
  assert.deepEqual(delays, [1125, 2250, 4500, 9000]);
});

test('invalid session forgets or keeps the session as told', async () => {
  for (const resumable of [true, false]) {
    const h = createHarness();
    await h.connect();
    h.socket.receive({ op: 9, d: resumable });
    await h.settle();
    assert.equal((await h.call('/state')).hasSession, resumable);
  }
});

test('halts on authentication close codes until the revision changes', async () => {
  const h = createHarness();
  await h.connect();
  h.socket.serverClose(4004);
  await h.settle();
  assert.equal(h.storage.alarm, null);
  h.clock += 60 * 60 * 1000;
  assert.deepEqual([(await h.call('/start')).status, h.sockets.length], ['halted', 1]);

  h.env.DISCORD_GATEWAY_REVISION = '2';
  await h.call('/start');
  assert.equal(h.sockets.length, 2);
});

test('waits out a rate limit and does not retry a 403', async () => {
  const limited = createHarness({
    responses: [() => Response.json({ retry_after: 0.5 }, { status: 429 })],
  });
  await limited.connect();
  const before = limited.clock;
  await limited.deliver();
  assert.equal(limited.requests.length, 2);
  assert.ok(limited.clock - before >= 500);
  assert.equal(limited.requests[0].body.nonce, limited.requests[1].body.nonce);

  const refused = createHarness({ responses: [() => new Response(null, { status: 403 })] });
  await refused.connect();
  await refused.deliver();
  assert.equal(refused.requests.length, 1);

  const unauthorized = createHarness({ responses: [() => new Response(null, { status: 401 })] });
  await unauthorized.connect();
  await unauthorized.deliver();
  assert.equal((await unauthorized.call('/state')).status, 'halted');
});

test('closes and stops its alarm once switched off', async () => {
  const h = createHarness();
  await h.connect();
  h.env.DISCORD_GATEWAY_ENABLED = 'false';
  await h.gateway.alarm();
  assert.equal(h.socket.closedWith, 4900);
  assert.equal(h.storage.alarm, null);
  assert.equal((await h.call('/start')).status, 'disabled');
  assert.equal(h.sockets.length, 1);
});

test('does not claim ready once heartbeats stop being acknowledged', async () => {
  const h = createHarness();
  await h.connect();
  h.clock += 10 * 60 * 1000;
  const health = await h.call('/state');
  assert.deepEqual([health.status, health.connected], ['stale', false]);
});

test('does not connect without configuration and serves only internal paths', async () => {
  const h = createHarness({ env: { DISCORD_BOT_TOKEN: '' } });
  assert.equal((await h.call('/start')).status, 'unconfigured');
  assert.equal(h.sockets.length, 0);
  const response = await h.gateway.fetch(new Request('https://internal/other'));
  assert.equal(response.status, 404);
});
