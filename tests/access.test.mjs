// Cloudflare Access checks with synthetic keys, tokens and identifiers. No network is used.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { before, test } from 'node:test';
import worker from '../dist/server/index.js';
import { ROOT } from '../scripts/build.mjs';
import { LocalD1 } from '../scripts/local-d1.mjs';
import { createAccessGuard } from '../src/server/access.js';

const ORIGIN = 'https://log.example.test';
const TEAM = 'synthetic-team.cloudflareaccess.com';
const ISSUER = `https://${TEAM}`;
const CERTS_URL = `${ISSUER}/cdn-cgi/access/certs`;
const AUDIENCE = 'a1'.repeat(32);
const ENV = { AUTH_MODE: 'cloudflare-access', ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUDIENCE, APP_ORIGIN: ORIGIN };
const NOW = Date.UTC(2025, 0, 15);
const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

let trusted;
let rotated;
let attacker;

async function createKey(kid) {
  const pair = await crypto.subtle.generateKey(
    { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  );
  const { n, e } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { kid, privateKey: pair.privateKey, jwk: { kid, kty: 'RSA', alg: 'RS256', use: 'sig', n, e } };
}

before(async () => {
  [trusted, rotated, attacker] = await Promise.all(['key-1', 'key-2', 'key-1'].map(createKey));
});

const encode = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

function claims(values = {}, now = NOW) {
  const seconds = Math.floor(now / 1000);
  return {
    iss: ISSUER,
    aud: [AUDIENCE],
    iat: seconds - 10,
    nbf: seconds - 10,
    exp: seconds + 3600,
    sub: 'synthetic-user',
    email: 'owner@example.test',
    ...values,
  };
}

async function sign(payload = claims(), { key = trusted, header = {} } = {}) {
  const input = `${encode({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...header })}.${encode(payload)}`;
  const signature = await crypto.subtle.sign(RSA, key.privateKey, Buffer.from(input));
  return `${input}.${Buffer.from(signature).toString('base64url')}`;
}

function setup({ keys = [trusted.jwk], respond } = {}) {
  const state = { now: NOW, keys, respond, calls: [] };
  const authorize = createAccessGuard({
    now: () => state.now,
    fetchKeys: async (url, init) => {
      state.calls.push({ url, init });
      return state.respond ? state.respond() : Response.json({ keys: state.keys });
    },
  });
  state.check = (token, { env = ENV, url = `${ORIGIN}/api/days`, headers = {} } = {}) => {
    const request = new Request(url, { headers: token ? { ...headers, 'cf-access-jwt-assertion': token } : headers });
    return authorize(request, env, new URL(url));
  };
  return state;
}

const refused = (promise, status, code) =>
  assert.rejects(promise, (error) => {
    assert.deepEqual([error.status, error.code], [status, code]);
    return true;
  });

test('accepts a correctly signed user token and reuses the keys', async () => {
  const guard = setup();
  await guard.check(await sign());
  await guard.check(await sign(claims({ aud: AUDIENCE })));
  assert.deepEqual(guard.calls.map(({ url }) => url), [CERTS_URL]);
  assert.equal(guard.calls[0].init.redirect, 'manual');
});

test('accepts a service token, which has no email', async () => {
  const { email, nbf, ...machine } = claims({ sub: '', common_name: 'synthetic-client.access' });
  await setup().check(await sign(machine));
});

test('a missing token is refused, whatever other identity headers say', async () => {
  const guard = setup();
  await refused(guard.check(null), 401, 'access_token_missing');
  const headers = {
    'cf-access-authenticated-user-email': 'owner@example.test',
    'cf-access-client-id': 'synthetic',
    cookie: `CF_Authorization=${await sign()}`,
  };
  await refused(guard.check(null, { headers }), 401, 'access_token_missing');
  assert.equal(guard.calls.length, 0);
});

test('refuses wrong claims without fetching keys', async () => {
  const guard = setup();
  const seconds = NOW / 1000;
  const cases = [
    { exp: seconds },
    { exp: seconds - 1 },
    { exp: undefined },
    { exp: String(seconds + 3600) },
    { nbf: seconds + 3600 },
    { iat: seconds + 3600 },
    { aud: ['b2'.repeat(32)] },
    { aud: undefined },
    { aud: [] },
    { iss: 'https://other-team.cloudflareaccess.com' },
    { iss: `${ISSUER}/` },
    { iss: undefined },
  ];
  for (const values of cases) await refused(guard.check(await sign(claims(values))), 401, 'access_token_invalid');
  assert.equal(guard.calls.length, 0);
});

test('refuses forged, altered and malformed tokens', async () => {
  const guard = setup();
  const [header, , signature] = (await sign()).split('.');
  const tokens = [
    await sign(claims(), { key: attacker }),
    `${header}.${encode(claims({ sub: 'someone-else' }))}.${signature}`,
    await sign(claims(), { header: { alg: 'none' } }),
    await sign(claims(), { header: { alg: 'HS256' } }),
    await sign(claims(), { header: { kid: undefined } }),
    await sign(claims(), { header: { crit: ['exp'] } }),
    `${encode({ alg: 'none', kid: 'key-1' })}.${encode(claims())}.`,
    `${header}.${encode('null')}.${signature}`,
    `${header}.${encode('{')}.${signature}`,
    `${header}.${encode(claims())}`,
    'not-a-token',
    '!.!.!',
    'x'.repeat(20_000),
  ];
  for (const token of tokens) await refused(guard.check(token), 401, 'access_token_invalid');
});

test('incomplete or placeholder configuration fails closed', async () => {
  const guard = setup();
  const token = await sign();
  const cases = [
    { AUTH_MODE: '' },
    { AUTH_MODE: 'none' },
    { AUTH_MODE: 'Cloudflare-Access' },
    { ACCESS_TEAM_DOMAIN: undefined },
    { ACCESS_TEAM_DOMAIN: ISSUER },
    { ACCESS_TEAM_DOMAIN: 'evil.example' },
    { ACCESS_TEAM_DOMAIN: 'evil.example/.cloudflareaccess.com' },
    { ACCESS_AUD: undefined },
    { ACCESS_AUD: '' },
    { APP_ORIGIN: undefined },
    { APP_ORIGIN: 'http://log.example.test' },
    { APP_ORIGIN: `${ORIGIN}/` },
  ];
  for (const values of cases) {
    await refused(guard.check(token, { env: { ...ENV, ...values } }), 503, 'access_misconfigured');
  }
  assert.equal(guard.calls.length, 0);
});

test('refuses unexpected hosts and plain HTTP, even with a valid token', async () => {
  const guard = setup();
  const token = await sign();
  for (const url of ['https://english-log.example.workers.dev/', 'https://log.example.test:8443/', 'http://log.example.test/']) {
    await refused(guard.check(token, { url }), 403, 'unexpected_host');
  }
});

test('refreshes keys on rotation and expiry, and limits refreshes for unknown key ids', async () => {
  const guard = setup();
  await guard.check(await sign());
  const next = await sign(claims({ exp: NOW / 1000 + 86_400 }), { key: rotated });

  await refused(guard.check(next), 401, 'access_token_invalid');
  assert.equal(guard.calls.length, 1, 'no refresh during the cooldown');

  guard.now += 61_000;
  guard.keys = [trusted.jwk, rotated.jwk];
  await guard.check(next);
  assert.equal(guard.calls.length, 2);

  guard.now += 59 * 60_000;
  await guard.check(next);
  assert.equal(guard.calls.length, 2);

  guard.now += 60_000;
  guard.keys = [trusted.jwk];
  await refused(guard.check(next), 401, 'access_token_invalid');
  assert.equal(guard.calls.length, 3, 'a withdrawn key stops working once the cache expires');
});

test('unavailable or unusable keys fail closed and are retried', async () => {
  const guard = setup();
  const token = await sign();
  const responses = [
    () => { throw new Error('PRIVATE network detail'); },
    () => new Response('error', { status: 500 }),
    () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
    () => new Response('<html>'),
    () => Response.json({}),
    () => Response.json({ keys: [] }),
    () => Response.json({ keys: [{ ...trusted.jwk, use: 'enc' }] }),
  ];
  for (const respond of responses) {
    guard.respond = respond;
    await refused(guard.check(token), 503, 'access_keys_unavailable');
  }
  guard.respond = undefined;
  await guard.check(token);
});

test('the built Worker protects pages and API, with safe errors and no logging', async (context) => {
  const calls = [];
  context.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url);
    return Response.json({ keys: [trusted.jwk] });
  });
  const logs = ['log', 'warn', 'error'].map((name) => context.mock.method(console, name, () => {}));
  const DB = await new LocalD1().applyMigrations(path.join(ROOT, 'dist', 'drizzle'));
  const send = (pathname, token, init = {}) =>
    worker.fetch(
      new Request(`${ORIGIN}${pathname}`, {
        ...init,
        headers: { ...init.headers, ...(token ? { 'cf-access-jwt-assertion': token } : {}) },
      }),
      { ...ENV, DB },
      {},
    );
  const valid = await sign(claims({}, Date.now()));
  const expired = await sign(claims({}, Date.now() - 86_400_000));

  for (const pathname of ['/', '/assets/client/app.js', '/api/days', '/api/export', '/missing']) {
    for (const [token, code] of [[null, 'access_token_missing'], [expired, 'access_token_invalid']]) {
      const response = await send(pathname, token);
      assert.equal(response.status, 401, pathname);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const text = await response.text();
      assert.equal(JSON.parse(text).error.code, code);
      assert.ok(!text.includes(expired) && !text.includes(TEAM) && !text.includes(AUDIENCE));
    }
  }
  assert.equal(calls.length, 0);

  assert.equal((await send('/', valid)).status, 200);
  assert.equal((await send('/api/days', valid)).status, 200);
  const crossSite = await send('/api/phrases/p1', valid, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
    body: '{"status":"learned"}',
  });
  assert.equal(crossSite.status, 403);
  assert.equal((await crossSite.json()).error.code, 'cross_origin');
  assert.deepEqual(calls, [CERTS_URL]);
  for (const log of logs) assert.equal(log.mock.callCount(), 0);
});

test('without AUTH_MODE nothing changes, even if other Access settings exist', async (context) => {
  const fetchMock = context.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected fetch'); });
  const { AUTH_MODE, ...rest } = ENV;
  for (const env of [undefined, {}, rest]) {
    assert.equal((await worker.fetch(new Request('http://127.0.0.1:8787/'), env, {})).status, 200);
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('the Wrangler template is locked down and holds only placeholders', async () => {
  const source = await readFile(path.join(ROOT, 'wrangler.example.jsonc'), 'utf8');
  // The template only uses whole-line comments, so JSON remains once they are removed.
  const config = JSON.parse(source.replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(config.main, 'dist/server/index.js');
  assert.equal(config.build.command, 'npm run build');
  assert.deepEqual(config.routes, [{ pattern: 'REPLACE_WITH_YOUR_DOMAIN', custom_domain: true }]);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.observability.enabled, false);
  assert.equal(config.vars.AUTH_MODE, 'cloudflare-access');
  assert.equal(config.vars.APP_ORIGIN, 'https://REPLACE_WITH_YOUR_DOMAIN');
  for (const flag of ['DISCORD_MENTIONS_ENABLED', 'DISCORD_GATEWAY_ENABLED', 'DISCORD_AI_ENABLED', 'DISCORD_VOCAB_AI_ENABLED']) {
    assert.equal(config.vars[flag], 'false', flag);
  }
  assert.equal(config.vars.DISCORD_CONTEXT_LIMIT, '0');
  const [database] = config.d1_databases;
  assert.equal(database.binding, 'DB');
  assert.equal(database.migrations_dir, 'drizzle');
  for (const value of [config.account_id, database.database_id, config.vars.ACCESS_TEAM_DOMAIN, config.vars.ACCESS_AUD]) {
    assert.match(value, /^REPLACE_WITH_/);
  }

  const response = await worker.fetch(new Request(config.vars.APP_ORIGIN), config.vars, {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'access_misconfigured');
});
