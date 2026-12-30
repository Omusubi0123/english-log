import { addDays, isValidDate, resolveTimeZone, todayInZone } from '../shared/dates.js';
import { HttpError, LIMITS, validateDaily, validatePhrasePatch } from './validate.js';
import { exportAll, getDaily, listDays, listPhrases, saveDaily, setPhraseStatus } from './repository.js';
import { createAccessGuard } from './access.js';
import { listVocabulary } from './vocabulary.js';
import { setVocabularyLearned, validateVocabularyLearnedPatch } from './vocabulary-learning.js';
import { discordStatus, runDiscord, validateDiscordSync } from './discord.js';
import { gatewayEnabled, gatewayStub } from './discord-gateway.js';
import { ASSETS } from './assets.generated.js';

// assets.generated.js has no source file: scripts/build.mjs defines ASSETS in the bundle.

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
};

const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, no-store',
      ...headers,
    },
  });
}

/**
 * Authentication belongs to the hosting layer and, if enabled, access.js. This only stops
 * another website from using the owner's browser session. Service calls carry neither
 * header and pass.
 */
function assertSameOrigin(request, env, url) {
  const refuse = () => {
    throw new HttpError(403, 'cross_origin', 'Cross-origin writes are not allowed.');
  };
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite !== null) {
    if (fetchSite !== 'same-origin') refuse();
    return;
  }
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== url.origin && origin !== env.APP_ORIGIN) refuse();
}

async function readJson(request) {
  const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') {
    throw new HttpError(415, 'unsupported_media_type', 'Content-Type must be application/json.');
  }

  const chunks = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > LIMITS.bodyBytes) {
        await reader.cancel();
        throw new HttpError(413, 'body_too_large', `The body must be at most ${LIMITS.bodyBytes} bytes.`);
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new HttpError(400, 'invalid_json', 'The body is not valid UTF-8 JSON.');
  }
}

function allowMethods(request, ...methods) {
  if (methods.includes(request.method)) return;
  if (request.method === 'HEAD' && methods.includes('GET')) return;
  throw new HttpError(405, 'method_not_allowed', `Use ${methods.join(' or ')} for this path.`, {
    headers: { allow: methods.join(', ') },
  });
}

/** Only "start" connects; asking for the state never does. No identifiers are passed on. */
async function gatewayHealth(env, { start = false } = {}) {
  if (!gatewayEnabled(env)) return { enabled: false };
  try {
    const response = await gatewayStub(env).fetch(start ? 'https://internal/start' : 'https://internal/state');
    const { status, connected, haltReason, lastAckAt, retryAt, aiCallsToday } = await response.json();
    return { enabled: true, status, connected, haltReason, lastAckAt, retryAt, aiCallsToday };
  } catch {
    return { enabled: true, status: 'unavailable', connected: false };
  }
}

// Discord endpoints exist only where the Worker verifies the owner itself.
function requireOwnerCheck(env) {
  if (env.AUTH_MODE === undefined) {
    throw new HttpError(503, 'discord_requires_access', 'Discord endpoints need AUTH_MODE to be set.');
  }
}

async function handleApi(request, env, url) {
  const db = env.DB;
  const timeZone = resolveTimeZone(env.TIME_ZONE);
  const today = todayInZone(timeZone);
  const path = url.pathname;
  const phraseMatch = /^\/api\/phrases\/([^/]+)$/.exec(path);
  const vocabularyMatch = /^\/api\/vocabulary\/([^/]+)$/.exec(path);
  const requireDb = () => {
    if (!db) throw new HttpError(503, 'database_unavailable', 'The D1 binding "DB" is not configured.');
  };

  if (path === '/api/daily') {
    allowMethods(request, 'GET', 'POST');
    if (request.method === 'POST') {
      assertSameOrigin(request, env, url);
      const input = await readJson(request);
      // One day of tolerance: the caller's time zone may be ahead of the configured one.
      const daily = validateDaily(input, { latestDate: addDays(today, 1) });
      requireDb();
      const result = await saveDaily(db, daily, new Date().toISOString());
      return json({ ok: true, ...result }, result.created ? 201 : 200);
    }
    const date = url.searchParams.get('date');
    if (!isValidDate(date)) {
      throw new HttpError(400, 'invalid_date', 'Query parameter "date" must be a real date in YYYY-MM-DD format.');
    }
    requireDb();
    const day = await getDaily(db, date);
    if (!day) throw new HttpError(404, 'day_not_found', 'No record exists for this date.');
    return json({ day });
  }

  if (path === '/api/days') {
    allowMethods(request, 'GET');
    requireDb();
    return json({ timeZone, today, days: await listDays(db) });
  }

  if (path === '/api/phrases') {
    allowMethods(request, 'GET');
    requireDb();
    return json({ phrases: await listPhrases(db) });
  }

  if (phraseMatch) {
    allowMethods(request, 'PATCH');
    assertSameOrigin(request, env, url);
    let id;
    try {
      id = decodeURIComponent(phraseMatch[1]);
    } catch {
      throw new HttpError(400, 'invalid_id', 'The phrase id is not correctly encoded.');
    }
    const status = validatePhrasePatch(await readJson(request));
    requireDb();
    const phrase = await setPhraseStatus(db, id, status, new Date().toISOString());
    if (!phrase) throw new HttpError(404, 'phrase_not_found', 'No phrase exists with this id.');
    return json({ phrase });
  }

  if (path === '/api/vocabulary') {
    allowMethods(request, 'GET');
    requireDb();
    return json({ vocabulary: await listVocabulary(db) });
  }

  if (vocabularyMatch) {
    allowMethods(request, 'PATCH');
    assertSameOrigin(request, env, url);
    let id;
    try {
      id = decodeURIComponent(vocabularyMatch[1]);
    } catch {
      throw new HttpError(400, 'invalid_id', 'The vocabulary id is not correctly encoded.');
    }
    const learned = validateVocabularyLearnedPatch(await readJson(request));
    requireDb();
    const entry = await setVocabularyLearned(db, id, learned);
    if (!entry) throw new HttpError(404, 'vocabulary_not_found', 'No word exists with this id.');
    return json({ entry });
  }

  if (path === '/api/discord/sync') {
    allowMethods(request, 'POST');
    requireOwnerCheck(env);
    assertSameOrigin(request, env, url);
    const options = validateDiscordSync(await readJson(request));
    requireDb();
    const result = await runDiscord(env, { ...options, manual: true });
    return json({ ok: result.status === 'ok', ...result });
  }

  if (path === '/api/discord/gateway/start') {
    allowMethods(request, 'POST');
    requireOwnerCheck(env);
    assertSameOrigin(request, env, url);
    if (!gatewayEnabled(env)) {
      throw new HttpError(503, 'gateway_not_configured', 'The Gateway is off or not fully configured.');
    }
    const gateway = await gatewayHealth(env, { start: true });
    return json({ ok: gateway.status !== 'unavailable', gateway });
  }

  if (path === '/api/discord/status') {
    allowMethods(request, 'GET');
    requireOwnerCheck(env);
    requireDb();
    return json({ ...(await discordStatus(env)), gateway: await gatewayHealth(env) });
  }

  if (path === '/api/export') {
    allowMethods(request, 'GET');
    requireDb();
    const data = { ...(await exportAll(db)), vocabulary: await listVocabulary(db) };
    return json(
      { format: 'english-log-export', version: 1, exportedAt: new Date().toISOString(), timeZone, ...data },
      200,
      { 'content-disposition': `attachment; filename="english-log-export-${today}.json"` },
    );
  }

  throw new HttpError(404, 'not_found', 'Unknown API path.');
}

function handleAsset(request, url) {
  const asset = ASSETS[url.pathname === '/' ? '/index.html' : url.pathname];
  if (!asset) {
    return new Response('Not found', {
      status: 404,
      headers: { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  allowMethods(request, 'GET');
  const headers = {
    ...SECURITY_HEADERS,
    'content-security-policy': CONTENT_SECURITY_POLICY,
    'content-type': asset.type,
    'cache-control': 'private, no-cache',
    etag: asset.etag,
  };
  if ((request.headers.get('if-none-match') ?? '').includes(asset.etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(asset.body, { status: 200, headers });
}

function toErrorResponse(error) {
  let known = error;
  if (!(error instanceof HttpError)) {
    const text = String(error?.message ?? '');
    if (/no such (table|column)/i.test(text)) {
      known = new HttpError(503, 'schema_missing', 'The database schema is missing. Apply the migrations.');
    } else if (/UNIQUE constraint/i.test(text)) {
      known = new HttpError(409, 'write_conflict', 'A concurrent write changed the same data. Retry the request.');
    } else {
      known = new HttpError(500, 'internal_error', 'An unexpected error occurred.');
    }
    // Only the code is logged: driver messages and request content may hold private text.
    console.error(`english-log error: ${known.code}`);
  }
  const body = { code: known.code, message: known.message };
  if (known.details) body.details = known.details;
  return json({ error: body }, known.status, known.headers);
}

const authorizeAccess = createAccessGuard();

export default {
  async fetch(request, env, ctx) {
    let response;
    try {
      const url = new URL(request.url);
      await authorizeAccess(request, env ?? {}, url);
      const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
      response = isApi ? await handleApi(request, env ?? {}, url) : handleAsset(request, url);
    } catch (error) {
      response = toErrorResponse(error);
    }
    if (request.method !== 'HEAD') return response;
    return new Response(null, { status: response.status, headers: response.headers });
  },

  // Codes only: never message text, identifiers or the token. The two tasks fail separately.
  async scheduled(controller, env, ctx) {
    const logFailure = (task) => (error) =>
      console.error(`english-log ${task}: ${error instanceof HttpError ? error.code : 'internal_error'}`);
    const startGateway = async () => {
      if (gatewayEnabled(env)) await gatewayStub(env).fetch('https://internal/start');
    };
    const importPosts = async () => {
      const result = await runDiscord(env);
      if (result.errors?.length) console.error(`english-log discord: ${result.errors.join(' ')}`);
    };
    await Promise.all([startGateway().catch(logFailure('gateway')), importPosts().catch(logFailure('discord'))]);
  },
};
