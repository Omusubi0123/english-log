// Local preview only: in-memory database, synthetic data, loopback interface.
import { createServer } from 'node:http';
import path from 'node:path';
import worker from '../dist/server/index.js';
import { DEFAULT_TIME_ZONE, todayInZone } from '../src/shared/dates.js';
import { vocabularyEntries, vocabularyInsert } from '../src/server/vocabulary.js';
import { createDemoDays, DEMO_STATUSES } from '../tests/fixtures/demo-data.mjs';
import { ROOT } from './build.mjs';
import { LocalD1 } from './local-d1.mjs';

if (!process.argv.includes('--demo')) {
  console.error('This server only runs in demo mode. Use "npm run demo".');
  process.exit(1);
}

const port = Number(process.env.PORT ?? 8787);
const origin = `http://127.0.0.1:${port}`;
const env = { DB: await new LocalD1().applyMigrations(path.join(ROOT, 'dist', 'drizzle')) };

async function call(method, pathname, body) {
  const response = await worker.fetch(
    new Request(`${origin}${pathname}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env,
    {},
  );
  if (!response.ok) throw new Error(`Demo seed failed: ${await response.text()}`);
}

if (!process.argv.includes('--empty')) {
  for (const day of createDemoDays(todayInZone(DEFAULT_TIME_ZONE))) await call('POST', '/api/daily', day);
  for (const [id, status] of DEMO_STATUSES) await call('PATCH', `/api/phrases/${id}`, { status });

  const notes = ['- rationale：根拠\n- look into：〜を調査する', '- これは当然だ：This is natural.', '- 互いに足を引っ張り合う：hold each other back'];
  const entries = notes.flatMap((content, index) => {
    const message = { id: String(index + 1), content, timestamp: new Date(Date.now() - index * 86400000).toISOString() };
    return vocabularyEntries(message, 'demo', DEFAULT_TIME_ZONE).entries;
  });
  await vocabularyInsert(env.DB, entries, new Date().toISOString()).run();
}

const server = createServer(async (incoming, outgoing) => {
  try {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const hasBody = incoming.method !== 'GET' && incoming.method !== 'HEAD';
    const response = await worker.fetch(
      new Request(new URL(incoming.url, `http://${incoming.headers.host ?? `127.0.0.1:${port}`}`), {
        method: incoming.method,
        headers: Object.entries(incoming.headers).map(([name, value]) => [name, String(value)]),
        body: hasBody ? Buffer.concat(chunks) : undefined,
      }),
      env,
      {},
    );
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing.writeHead(500, { 'content-type': 'text/plain' });
    outgoing.end('Local demo server error');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`English Log demo (synthetic data, in memory): ${origin}`);
  console.log('Everything is discarded when this process stops. Press Ctrl+C to quit.');
});
