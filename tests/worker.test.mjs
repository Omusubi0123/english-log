// Runs the built Worker against real SQLite with the built migrations.
import assert from 'node:assert/strict';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import worker from '../dist/server/index.js';
import { ROOT } from '../scripts/build.mjs';
import { LocalD1 } from '../scripts/local-d1.mjs';
import { createDemoDays } from './fixtures/demo-data.mjs';

const ORIGIN = 'https://log.example.test';
let env;

beforeEach(async () => {
  env = { DB: await new LocalD1().applyMigrations(path.join(ROOT, 'dist', 'drizzle')) };
});

function send(method, pathname, body, headers = {}) {
  const init = { method, headers };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json', ...headers };
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return worker.fetch(new Request(`${ORIGIN}${pathname}`, init), env, {});
}

async function read(pathname) {
  const response = await send('GET', pathname);
  assert.equal(response.status, 200, pathname);
  return response.json();
}

async function expectError(response, status, code) {
  assert.equal(response.status, status);
  const { error } = await response.json();
  assert.equal(error.code, code);
  return error;
}

const correction = (id, values = {}) => ({
  id,
  original: 'I opened issue.',
  corrected: 'I opened an issue.',
  reason: '冠詞が必要です。',
  category: '冠詞',
  ...values,
});
const phrase = (id, english, values = {}) => ({ id, japanese: '確認', english, category: '確認', ...values });
const daily = (values = {}) => ({
  date: '2025-01-15',
  wordCount: 120,
  reviewedMessages: 8,
  correctedMessages: 2,
  summary: 'まとめ',
  coverage: 'complete',
  corrections: [correction('c1'), correction('c2', { category: '時制' })],
  phrases: [phrase('p1', 'Just to double-check')],
  ...values,
});

test('stores a day and reads it back in order', async () => {
  const response = await send('POST', '/api/daily', daily());
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), {
    ok: true,
    date: '2025-01-15',
    created: true,
    corrections: 2,
    phrasesAdded: 1,
    phrasesMatched: 0,
  });

  const { day } = await read('/api/daily?date=2025-01-15');
  assert.equal(day.wordCount, 120);
  assert.equal(day.coverage, 'complete');
  assert.deepEqual(day.corrections, daily().corrections);
  assert.equal(day.phrases[0].english, 'Just to double-check');
  assert.equal(day.phrases[0].status, 'new');

  const { days, timeZone } = await read('/api/days');
  assert.equal(timeZone, 'Asia/Singapore');
  assert.equal(days[0].correctionCount, 2);
  assert.deepEqual(days[0].categories, [{ category: '冠詞', count: 1 }, { category: '時制', count: 1 }]);
});

test('reposting is idempotent, replaces the day and keeps other days', async () => {
  await send('POST', '/api/daily', daily({ date: '2025-01-14' }));
  await send('POST', '/api/daily', daily());
  assert.equal((await send('POST', '/api/daily', daily())).status, 200);

  await send('POST', '/api/daily', daily({ wordCount: 0, coverage: 'partial', correctedMessages: 1, corrections: [correction('c9')] }));
  const { days } = await read('/api/days');
  assert.deepEqual(days.map(({ date, wordCount, coverage, correctionCount }) => [date, wordCount, coverage, correctionCount]), [
    ['2025-01-14', 120, 'complete', 2],
    ['2025-01-15', 0, 'partial', 1],
  ]);
  assert.equal((await read('/api/phrases')).phrases.length, 1);
});

test('phrases are deduplicated by normalized text and keep their status', async () => {
  await send('POST', '/api/daily', daily());
  const patched = await send('PATCH', '/api/phrases/p1', { status: 'learned' });
  assert.equal(patched.status, 200);
  assert.equal((await patched.json()).phrase.status, 'learned');

  await send('POST', '/api/daily', daily());
  await send(
    'POST',
    '/api/daily',
    daily({
      date: '2025-01-16',
      phrases: [phrase('other', '  just to DOUBLE-check. ', { example: 'An example.' }), phrase('again', 'Just to double\u2010check!')],
    }),
  );
  const { phrases } = await read('/api/phrases');
  assert.equal(phrases.length, 1);
  assert.equal(phrases[0].id, 'p1');
  assert.equal(phrases[0].english, 'Just to double-check');
  assert.equal(phrases[0].example, 'An example.');
  assert.equal(phrases[0].status, 'learned');
  assert.equal(phrases[0].dateAdded, '2025-01-15');
});

test('an id reused on another day never overwrites the older phrase', async () => {
  await send('POST', '/api/daily', daily());
  const next = daily({ date: '2025-01-16', phrases: [phrase('p1', 'On a different note')] });
  await send('POST', '/api/daily', next);
  await send('POST', '/api/daily', next);
  const { phrases } = await read('/api/phrases');
  assert.deepEqual(phrases.map(({ id, english }) => [id, english]), [
    ['p1@2025-01-16', 'On a different note'],
    ['p1', 'Just to double-check'],
  ]);
  assert.equal((await send('PATCH', '/api/phrases/p1%402025-01-16', { status: 'later' })).status, 200);
});

test('phrases can be edited, chained and omitted on the same day', async () => {
  await send('POST', '/api/daily', daily({ phrases: [phrase('p1', 'One'), phrase('p2', 'Two')] }));
  await send('PATCH', '/api/phrases/p1', { status: 'later' });
  const response = await send('POST', '/api/daily', daily({ phrases: [phrase('p1', 'Three'), phrase('p2', 'One')] }));
  assert.equal(response.status, 200);
  let { phrases } = await read('/api/phrases');
  assert.deepEqual(Object.fromEntries(phrases.map(({ id, english }) => [id, english])), { p1: 'Three', p2: 'One' });
  assert.equal(phrases.find(({ id }) => id === 'p1').status, 'later');

  await send('POST', '/api/daily', daily({ phrases: [] }));
  ({ phrases } = await read('/api/phrases'));
  assert.equal(phrases.length, 2);
});

test('a failed write leaves the previous day untouched', async () => {
  await send('POST', '/api/daily', daily());
  env.DB.database.exec(
    "CREATE TRIGGER refuse BEFORE INSERT ON phrases BEGIN SELECT RAISE(ABORT, 'refused'); END",
  );
  const failed = await send('POST', '/api/daily', daily({ wordCount: 999, corrections: [correction('x')], phrases: [phrase('new', 'New')] }));
  await expectError(failed, 500, 'internal_error');
  const { day } = await read('/api/daily?date=2025-01-15');
  assert.equal(day.wordCount, 120);
  assert.equal(day.corrections.length, 2);
});

test('validation reports each problem by path', async () => {
  const cases = [
    [daily({ date: '2025-02-30' }), '$.date'],
    [daily({ date: '2999-01-01' }), '$.date'],
    [daily({ wordCount: '120' }), '$.wordCount'],
    [daily({ wordCount: 1.5 }), '$.wordCount'],
    [daily({ wordCount: -1 }), '$.wordCount'],
    [daily({ correctedMessages: 9 }), '$.correctedMessages'],
    [daily({ correctedMessages: 0 }), '$.correctedMessages'],
    [daily({ coverage: 'most' }), '$.coverage'],
    [daily({ extra: true }), '$.extra'],
    [daily({ corrections: {} }), '$.corrections'],
    [daily({ corrections: [correction('c1'), correction('c1')] }), '$.corrections[1].id'],
    [daily({ corrections: [correction('bad id')] }), '$.corrections[0].id'],
    [daily({ corrections: [correction('c1', { corrected: 'I opened issue.' })] }), '$.corrections[0].corrected'],
    [daily({ corrections: [correction('c1', { reason: ' ' })] }), '$.corrections[0].reason'],
    [daily({ phrases: [phrase('p1', 'x'.repeat(501))] }), '$.phrases[0].english'],
    [daily({ phrases: [phrase('p1', 'A', { status: 'learned' })] }), '$.phrases[0].status'],
    [daily({ phrases: [null] }), '$.phrases[0]'],
    [[], '$'],
  ];
  for (const [body, expected] of cases) {
    const error = await expectError(await send('POST', '/api/daily', body), 400, 'invalid_payload');
    assert.ok(error.details.some((item) => item.path === expected), `${expected}: ${JSON.stringify(error.details)}`);
  }
  const { summary, ...incomplete } = daily();
  const error = await expectError(await send('POST', '/api/daily', incomplete), 400, 'invalid_payload');
  assert.deepEqual(error.details, [{ path: '$.summary', message: 'is required' }]);
  assert.deepEqual((await read('/api/days')).days, []);
});

test('rejects malformed, oversized and non-JSON bodies', async () => {
  await expectError(await send('POST', '/api/daily', '{'), 400, 'invalid_json');
  await expectError(await send('POST', '/api/daily', '{}', { 'content-type': 'text/plain' }), 415, 'unsupported_media_type');
  await expectError(await send('POST', '/api/daily', JSON.stringify('x'.repeat(1024 * 1024))), 413, 'body_too_large');
});

test('writes: same-origin browsers and service calls pass, other sites do not', async () => {
  const allowed = [{}, { 'sec-fetch-site': 'same-origin' }, { origin: ORIGIN }];
  for (const headers of allowed) assert.ok((await send('POST', '/api/daily', daily(), headers)).ok, JSON.stringify(headers));

  const refused = [
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
    { origin: 'https://evil.example' },
    { origin: 'null' },
  ];
  for (const headers of refused) {
    await expectError(await send('POST', '/api/daily', daily(), headers), 403, 'cross_origin');
    await expectError(await send('PATCH', '/api/phrases/p1', { status: 'learned' }, headers), 403, 'cross_origin');
  }
  env.APP_ORIGIN = 'https://public.example.test';
  assert.ok((await send('POST', '/api/daily', daily(), { origin: env.APP_ORIGIN })).ok);
});

test('clear errors for missing records, paths, methods and dates', async () => {
  await expectError(await send('GET', '/api/daily?date=2025-01-15'), 404, 'day_not_found');
  await expectError(await send('GET', '/api/daily'), 400, 'invalid_date');
  await expectError(await send('GET', '/api/nothing'), 404, 'not_found');
  await expectError(await send('PATCH', '/api/phrases/none', { status: 'learned' }), 404, 'phrase_not_found');
  await expectError(await send('PATCH', '/api/phrases/none', { status: 'done' }), 400, 'invalid_payload');
  await expectError(await send('PATCH', '/api/phrases/%E0%A4%A', { status: 'learned' }), 400, 'invalid_id');
  const response = await send('DELETE', '/api/daily');
  assert.equal(response.headers.get('allow'), 'GET, POST');
  await expectError(response, 405, 'method_not_allowed');
});

test('a missing database or schema is reported without internals', async () => {
  env = {};
  await expectError(await send('GET', '/api/days'), 503, 'database_unavailable');
  env = { DB: new LocalD1() };
  const error = await expectError(await send('GET', '/api/days'), 503, 'schema_missing');
  assert.doesNotMatch(error.message, /SELECT|days/);
});

test('an export restores into an empty database', async () => {
  await send('POST', '/api/daily', daily());
  await send('POST', '/api/daily', daily({ date: '2025-01-16', phrases: [phrase('p1', 'On a different note', { example: 'Ex.' })] }));
  const exported = await read('/api/export');
  assert.equal(exported.format, 'english-log-export');

  env = { DB: await new LocalD1().applyMigrations(path.join(ROOT, 'dist', 'drizzle')) };
  for (const day of exported.days) assert.equal((await send('POST', '/api/daily', day)).status, 201);
  assert.deepEqual((await read('/api/export')).days, exported.days);
});

test('serves the app with a strict policy and no stored data', async () => {
  await send('POST', '/api/daily', daily({ summary: 'PRIVATE-MARKER' }));
  const page = await send('GET', '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'.*script-src 'self'/);
  const html = await page.text();
  assert.doesNotMatch(html, /PRIVATE-MARKER/);

  for (const [, url] of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) assert.equal((await send('GET', url)).status, 200, url);
  const cached = await send('GET', '/', undefined, { 'if-none-match': page.headers.get('etag') });
  assert.equal(cached.status, 304);
  const head = await send('HEAD', '/');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await send('GET', '/src/server/index.js')).status, 404);
});

test('synthetic demo data satisfies the public contract', async () => {
  const days = createDemoDays('2025-06-30');
  assert.deepEqual(createDemoDays('2025-06-30'), days);
  for (const day of days) {
    const response = await send('POST', '/api/daily', day);
    assert.equal(response.status, 201, await response.text());
  }
  assert.equal((await read('/api/phrases')).phrases.length, 15);
});
