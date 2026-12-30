// What a stranger copies from this repository must work, and must not point at anyone's deployment.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import worker from '../dist/server/index.js';
import { ROOT } from '../scripts/build.mjs';
import { LocalD1 } from '../scripts/local-d1.mjs';

const readme = await readFile(path.join(ROOT, 'README.md'), 'utf8');
const block = (marker) => JSON.parse(new RegExp(`<!-- ${marker} -->\\n\`\`\`json\\n([\\s\\S]*?)\\n\`\`\``).exec(readme)[1]);

async function createApp() {
  const env = { DB: await new LocalD1().applyMigrations(path.join(ROOT, 'dist', 'drizzle')) };
  return async (pathname, body) => {
    const init = body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const response = await worker.fetch(new Request(`https://log.example.test${pathname}`, init), env, {});
    return { status: response.status, data: await response.json() };
  };
}

test('the README example is accepted and reads back as the README describes', async () => {
  const call = await createApp();
  const sent = block('daily-example');
  const posted = await call('/api/daily', sent);
  assert.equal(posted.status, 201);
  assert.equal(posted.data.ok, true);

  const { day } = (await call(`/api/daily?date=${sent.date}`)).data;
  for (const key of ['date', 'wordCount', 'reviewedMessages', 'correctedMessages', 'summary', 'coverage', 'corrections']) {
    assert.deepEqual(day[key], sent[key], key);
  }
  const { phrases } = (await call('/api/phrases')).data;
  assert.deepEqual(phrases.map((phrase) => phrase.english), sent.phrases.map((phrase) => phrase.english));
});

test('the README schema requires and limits what the API does', async () => {
  const call = await createApp();
  const schema = block('daily-schema');
  const sent = block('daily-example');
  const targets = [
    [schema, (body) => body],
    [schema.properties.corrections.items, (body) => body.corrections[0]],
    [schema.properties.phrases.items, (body) => body.phrases[0]],
  ];
  for (const [part, pick] of targets) {
    assert.deepEqual(Object.keys(pick(sent)).sort(), Object.keys(part.properties).sort());
    for (const [key, rule] of Object.entries(part.properties)) {
      const without = structuredClone(sent);
      delete pick(without)[key];
      if (part.required.includes(key)) assert.equal((await call('/api/daily', without)).status, 400, `missing ${key}`);
      else assert.ok((await call('/api/daily', without)).status < 300, `optional ${key}`);

      if (!rule.maxLength) continue;
      const tooLong = structuredClone(sent);
      pick(tooLong)[key] = 'a'.repeat(rule.maxLength + 1);
      assert.equal((await call('/api/daily', tooLong)).status, 400, `long ${key}`);
    }
  }
});

test('the README and template point at no particular deployment', async () => {
  const template = await readFile(path.join(ROOT, 'wrangler.example.jsonc'), 'utf8');
  for (const text of [readme, template]) assert.doesNotMatch(text, /omusubiy\.com|appgprj_/);
  assert.match(readme, /```text\n公開リポジトリ https:\/\/github\.com\/Omusubi0123\/english-log の README\.md/);
  const ignored = await readFile(path.join(ROOT, '.gitignore'), 'utf8');
  for (const name of ['wrangler.jsonc', '.openai/hosting.json', 'private/']) assert.ok(ignored.includes(`\n${name}\n`), name);
});
