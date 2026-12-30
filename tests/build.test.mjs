import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { build, ROOT } from '../scripts/build.mjs';

const folders = ['a', 'b'].map((name) => path.join(ROOT, '.local', `test-build-${name}`));
after(() => Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true }))));

async function snapshot(folder) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)).sort();
  return Promise.all(files.map(async (file) => [path.relative(folder, file), await readFile(file, 'utf8')]));
}

test('two builds are byte-identical', async () => {
  for (const folder of folders) await build(folder);
  const [first, second] = await Promise.all(folders.map(snapshot));
  assert.deepEqual(first, second);
});

test('the bundle is self-contained, without demo data or external resources', async () => {
  const bundle = await readFile(path.join(ROOT, 'dist', 'server', 'index.js'), 'utf8');
  assert.doesNotMatch(bundle, /^import\s/m);
  assert.doesNotMatch(bundle, /demo-phrase|SYNTHETIC|local-d1|node:sqlite/);
  assert.doesNotMatch(bundle, /CREATE TABLE|ALTER TABLE/i);
  const external = [...bundle.matchAll(/https?:\/\/[^\s"'\\]+/g)].map(([url]) => url);
  // The second one is the owner's own Access issuer, contacted only if AUTH_MODE is set.
  // The third is the only Discord REST base URL, used only if a bot token is configured.
  // The last two address the Durable Object through its binding; nothing leaves for them.
  assert.deepEqual(
    [...new Set(external)].sort(),
    [
      'http://www.w3.org/2000/svg',
      'https://${teamDomain}`,',
      'https://discord.com/api/v10',
      'https://internal/start',
      'https://internal/state',
    ],
  );
});

test('the bundle exports the Worker and the Durable Object class once', async () => {
  const exports = await import('../dist/server/index.js');
  assert.deepEqual(Object.keys(exports).sort(), ['DiscordGateway', 'default']);
});

test('each migration file holds one statement and is copied in order', async () => {
  const source = (await readdir(path.join(ROOT, 'drizzle'))).filter((name) => name.endsWith('.sql')).sort();
  assert.deepEqual((await readdir(path.join(ROOT, 'dist', 'drizzle'))).sort(), source);
  for (const [index, name] of source.entries()) {
    assert.ok(name.startsWith(`${String(index).padStart(4, '0')}_`), name);
    const sql = await readFile(path.join(ROOT, 'drizzle', name), 'utf8');
    assert.equal(sql.match(/;/g).length, 1, name);
  }
});

test('client code never uses HTML injection or browser storage', async () => {
  const entries = await readdir(path.join(ROOT, 'src', 'client'), { recursive: true, withFileTypes: true });
  for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith('.js'))) {
    const source = await readFile(path.join(entry.parentPath, entry.name), 'utf8');
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|localStorage|sessionStorage/, entry.name);
  }
});

test('refuses to write outside the project', async () => {
  await assert.rejects(build(path.resolve(ROOT, '..', 'elsewhere')), /inside the project/);
  await assert.rejects(build(ROOT), /inside the project/);
});
