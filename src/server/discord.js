import { addDays, resolveTimeZone, todayInZone } from '../shared/dates.js';
import { HttpError } from './validate.js';
import { vocabularyEntries, vocabularyHide, vocabularyInsert, vocabularySourceFill } from './vocabulary.js';
import { countPendingTranslations, isTranslationUnderWay, translatePending } from './translate.js';

// Discord over REST only. One run does a bounded amount of work so that it fits the free
// Workers limits, and everything needed to resume is in D1. Tokens, message text and
// answers are never logged.

const DISCORD_API = 'https://discord.com/api/v10';
const DISCORD_EPOCH = 1420070400000;
const SNOWFLAKE_PATTERN = /^[1-9]\d{16,19}$/;
const DISCORD_PAGE = 50;
const DISCORD_TIMEOUT_MS = 5000;
const DAILY_HOUR = 22;
// Shorter than the cron interval, so an interrupted run never blocks the next one for long.
const LEASE_MS = 55 * 1000;
const MENTION_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const REPORT_RETRY_MS = 5 * 60 * 1000;
const AI_DAILY_LIMIT = 20;
const AI_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';
const AI_TIMEOUT_MS = 20 * 1000;
const AI_QUESTION_LIMIT = 1000;
const AI_PROMPT =
  'You answer one question from a person learning English. Reply briefly in the language of the question. ' +
  'You have no tools, memory or other context.';
const AI_FALLBACK = 'メンションを受け取りました。現在はAI回答を利用できません。';
const EMPTY_QUESTION = 'メンションを受け取りました。質問を本文に書いて、もう一度送ってください。';

const STATE_UPSERT =
  'INSERT INTO discord_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value';

/** null when Discord is not set up at all; fails closed when it is only partly set up. */
function readDiscordConfig(env) {
  if (!env.DISCORD_BOT_TOKEN) return null;
  const config = {
    token: env.DISCORD_BOT_TOKEN,
    guild: env.DISCORD_GUILD_ID,
    info: env.DISCORD_INFO_CHANNEL_ID,
    report: env.DISCORD_REPORT_CHANNEL_ID,
    mention: env.DISCORD_MENTION_CHANNEL_ID,
    owner: env.DISCORD_OWNER_ID,
  };
  const ids = [config.guild, config.info, config.report, config.mention, config.owner];
  if (env.DISCORD_BOT_ID) ids.push(env.DISCORD_BOT_ID);
  if (!ids.every((id) => typeof id === 'string' && SNOWFLAKE_PATTERN.test(id))) {
    throw new HttpError(503, 'discord_misconfigured', 'Discord identifiers are missing or invalid.');
  }
  return { ...config, botId: env.DISCORD_BOT_ID || null };
}

const snowflakeAt = (ms) => String(BigInt(Math.max(0, ms - DISCORD_EPOCH)) << 22n);
const compareIds = (a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
const newestId = (messages, fallback) =>
  messages.reduce((latest, message) => (compareIds(message.id, latest) > 0 ? message.id : latest), fallback);

/** The most recent date whose 22:00 has passed in the given zone. */
function dueReportDate(timeZone, now) {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));
  const today = todayInZone(timeZone, new Date(now));
  return hour >= DAILY_HOUR ? today : addDays(today, -1);
}

function createRun(env, config, now) {
  const db = env.DB;
  const state = new Map();

  const stateStatement = (key, value) => db.prepare(STATE_UPSERT).bind(key, String(value));
  /** Writes state entries, with any other statements before them, in one transaction. */
  async function commit(entries, statements = []) {
    const pairs = Object.entries(entries);
    const results = await db.batch([...statements, ...pairs.map(([key, value]) => stateStatement(key, value))]);
    for (const [key, value] of pairs) state.set(key, String(value));
    return results;
  }

  async function loadState() {
    const { results } = await db.prepare('SELECT key, value FROM discord_state').all();
    for (const { key, value } of results) state.set(key, value);
  }

  async function api(method, path, body) {
    let response;
    try {
      response = await fetch(`${DISCORD_API}${path}`, {
        method,
        redirect: 'manual',
        headers: {
          authorization: `Bot ${config.token}`,
          'user-agent': 'DiscordBot (english-log, 1.0)',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS),
      });
    } catch {
      throw new HttpError(502, 'discord_unreachable', 'Discord could not be reached.');
    }
    if (response.status === 429) {
      const data = await response.json().catch(() => ({}));
      const seconds = Number(data.retry_after ?? response.headers.get('retry-after')) || 60;
      await commit({ retry_at: now + Math.ceil(seconds * 1000) });
      throw new HttpError(429, 'discord_rate_limited', 'Discord asked to retry later.');
    }
    if (response.status < 200 || response.status >= 300) {
      const error = new HttpError(502, `discord_http_${response.status}`, 'Discord refused the request.');
      error.upstream = response.status;
      throw error;
    }
    return response.json();
  }

  /** A configured channel is used only after Discord confirms it belongs to the server. */
  async function verifyChannel(channel) {
    const key = `channel_ok:${config.guild}:${channel}`;
    if (state.has(key)) return;
    const data = await api('GET', `/channels/${channel}`);
    if (data.guild_id !== config.guild) {
      throw new HttpError(503, 'discord_wrong_guild', 'A configured channel is not in the configured server.');
    }
    await commit({ [key]: 1 });
  }

  async function botId() {
    if (config.botId) return config.botId;
    if (!state.has('bot_id')) {
      const me = await api('GET', '/users/@me');
      if (!SNOWFLAKE_PATTERN.test(me.id)) throw new HttpError(502, 'discord_bad_response', 'Unexpected response.');
      await commit({ bot_id: me.id });
    }
    return state.get('bot_id');
  }

  const fromOwner = (message) =>
    message.author?.id === config.owner && !message.author.bot && !message.webhook_id && [0, 19].includes(message.type);
  const mentionsBot = (message, id) => fromOwner(message) && (message.mentions ?? []).some((user) => user.id === id);

  /** Without the Message Content intent Discord sends empty text; do not move past it. */
  function assertReadable(messages) {
    const owned = messages.filter(fromOwner);
    const isBlank = (message) =>
      !message.content &&
      !message.poll &&
      ![message.attachments, message.embeds, message.sticker_items, message.message_snapshots].some((list) => list?.length);
    if (owned.length > 0 && owned.every(isBlank)) {
      throw new HttpError(503, 'discord_content_unavailable', 'Enable the Message Content intent for the bot.');
    }
  }

  const queueReply = (channel, id) =>
    db.prepare('INSERT OR IGNORE INTO discord_replies (message_id, channel_id) VALUES (?, ?)').bind(id, channel);

  async function scanMentions(channel) {
    const key = `mention_cursor:${channel}`;
    const cursor = state.get(key);
    // Only the casual channel looks back on the first run; elsewhere old posts are left alone.
    if (cursor === undefined && channel !== config.mention) {
      await commit({ [key]: snowflakeAt(now) });
      return;
    }
    await verifyChannel(channel);
    const id = await botId();
    const query = cursor === undefined ? 'limit=100' : `after=${cursor}&limit=${DISCORD_PAGE}`;
    const messages = await api('GET', `/channels/${channel}/messages?${query}`);
    let found = messages.filter((message) => mentionsBot(message, id));
    if (cursor === undefined) {
      found = found.filter((message) => now - Date.parse(message.timestamp) <= MENTION_LOOKBACK_MS);
    }
    const next = newestId(messages, cursor ?? snowflakeAt(now - MENTION_LOOKBACK_MS));
    if (next === cursor) return;
    // Queued and passed in one transaction, so a mention can be neither lost nor repeated.
    await commit({ [key]: next }, found.map((message) => queueReply(channel, message.id)));
  }

  /** Owner-requested reply to one older message in the casual channel. */
  async function queueTarget(messageId) {
    await verifyChannel(config.mention);
    const message = await api('GET', `/channels/${config.mention}/messages/${messageId}`);
    if (!mentionsBot(message, await botId())) {
      throw new HttpError(400, 'discord_not_a_mention', 'That message is not a mention of the bot by the owner.');
    }
    await queueReply(config.mention, messageId).run();
  }

  async function askModel(question) {
    if (env.DISCORD_AI_ENABLED !== 'true' || !env.AI) return AI_FALLBACK;
    const quota = await db
      .prepare(
        `INSERT INTO discord_state (key, value) VALUES (?, '1')
         ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 WHERE CAST(value AS INTEGER) < ?
         RETURNING value`,
      )
      // Counted per UTC day, like the free Workers AI allocation.
      .bind(`ai_calls:${new Date(now).toISOString().slice(0, 10)}`, AI_DAILY_LIMIT)
      .first();
    if (!quota) return AI_FALLBACK;
    let timer;
    try {
      const result = await Promise.race([
        env.AI.run(env.DISCORD_AI_MODEL || AI_MODEL, {
          messages: [
            { role: 'system', content: AI_PROMPT },
            { role: 'user', content: question },
          ],
          max_tokens: 300,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), AI_TIMEOUT_MS);
        }),
      ]);
      const text = typeof result?.response === 'string' ? result.response.trim() : '';
      // allowed_mentions already blocks pings; this also keeps mention markup out of the text.
      return text.replace(/<[@#][!&]?\d+>/g, '').replace(/@(?=everyone|here)/g, '@\u200b').slice(0, 1900) || AI_FALLBACK;
    } catch {
      return AI_FALLBACK;
    } finally {
      clearTimeout(timer);
    }
  }

  /** At most one reply per run. It is marked sent only after Discord accepted it. */
  async function sendReply(only = null) {
    const job = await db
      .prepare(
        `UPDATE discord_replies SET attempts = attempts + 1, next_attempt_at = ?
         WHERE message_id = (SELECT message_id FROM discord_replies
           WHERE status = 'pending' AND next_attempt_at <= ? AND message_id = COALESCE(?, message_id)
           ORDER BY next_attempt_at, message_id LIMIT 1)
         RETURNING message_id, channel_id, answer, attempts`,
      )
      .bind(now + LEASE_MS, now, only)
      .first();
    if (!job) return 0;
    const { message_id: id, channel_id: channel } = job;
    const finish = (status) =>
      db.prepare('UPDATE discord_replies SET status = ?, answer = NULL WHERE message_id = ?').bind(status, id).run();
    // The channel may have been reconfigured since the mention was queued.
    if (![config.info, config.report, config.mention].includes(channel)) {
      await finish('gone');
      return 0;
    }
    try {
      let answer = job.answer;
      if (answer === null) {
        await verifyChannel(channel);
        const bot = await botId();
        const message = await api('GET', `/channels/${channel}/messages/${id}`);
        if (!mentionsBot(message, bot)) {
          await finish('gone');
          return 0;
        }
        const question = message.content.replace(new RegExp(`<@!?${bot}>`, 'g'), '').trim();
        answer = question ? await askModel(question.slice(0, AI_QUESTION_LIMIT)) : EMPTY_QUESTION;
        // Kept only until delivery, so that a retry does not call the model again.
        await db.prepare('UPDATE discord_replies SET answer = ? WHERE message_id = ?').bind(answer, id).run();
      }
      await api('POST', `/channels/${channel}/messages`, {
        content: answer,
        message_reference: { message_id: id, channel_id: channel, guild_id: config.guild, fail_if_not_exists: true },
        allowed_mentions: { parse: [], replied_user: false },
        nonce: `r${id}`,
        enforce_nonce: true,
      });
    } catch (error) {
      if (error.upstream === 404) {
        await finish('gone');
        return 0;
      }
      const delay = Math.min(60 * 60 * 1000, LEASE_MS * 2 ** Math.min(job.attempts - 1, 10));
      await db.prepare('UPDATE discord_replies SET next_attempt_at = ? WHERE message_id = ?').bind(now + delay, id).run();
      throw error;
    }
    await finish('sent');
    return 1;
  }

  /** Adds to a counter; used inside a batch, so it moves together with what it counts. */
  const addState = (name, sql, value) =>
    db
      .prepare(
        `INSERT INTO discord_state (key, value) VALUES ('${name}', CAST(${sql} AS INTEGER))
         ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + CAST(excluded.value AS INTEGER)
         RETURNING key, value`,
      )
      .bind(value);

  /**
   * Imports one page of a pass that walks from the newest post backwards. A pass ends at the
   * newest post of the last completed pass, or at the start of the channel. Its own newest post
   * is saved with the first page and becomes the cursor only when the pass is complete.
   */
  async function importPage(timeZone) {
    const channel = config.info;
    const key = `info_cursor:${channel}`;
    const beforeKey = `info_before:${channel}`;
    const topKey = `info_top:${channel}`;
    const coversKey = `info_covers:${channel}`;
    const doneKey = `backfilled:${channel}`;
    await verifyChannel(channel);
    const floor = state.get(key) || '0';
    // While rereading history, only posts newer than the old cursor count as today's news.
    const reread = state.get(`reparse:${channel}`) || null;
    const before = state.get(beforeKey) || '';
    const query = `${before ? `before=${before}&` : ''}limit=${DISCORD_PAGE}`;
    const messages = await api('GET', `/channels/${channel}/messages?${query}`);
    const ordered = [...messages].sort((a, b) => compareIds(a.id, b.id));
    const fresh = ordered.filter((message) => compareIds(message.id, floor) > 0);
    assertReadable(fresh);

    const entries = [];
    const oldEntries = [];
    const superseded = [];
    let skipped = 0;
    let newSkipped = 0;
    for (const message of fresh) {
      if (!fromOwner(message)) continue;
      const parsed = vocabularyEntries(message, channel, timeZone);
      const isOld = reread !== null && compareIds(message.id, reread) <= 0;
      (isOld ? oldEntries : entries).push(...parsed.entries);
      superseded.push(...parsed.superseded);
      skipped += parsed.skipped;
      if (!isOld) newSkipped += parsed.skipped;
    }

    const isBackfill = !state.has(doneKey);
    const complete = messages.length < DISCORD_PAGE || fresh.length < messages.length;
    const top = before ? state.get(topKey) : newestId(fresh, floor);
    // The report date this pass can vouch for: it sees nothing posted after it started.
    const covers = before ? state.get(coversKey) : dueReportDate(timeZone, now);
    const updates = complete
      ? { [key]: top, [beforeKey]: '', [topKey]: '', [coversKey]: covers }
      : { [beforeKey]: ordered[0].id, [topKey]: top, [coversKey]: covers };
    if (complete && reread !== null) updates[`reparse:${channel}`] = '';
    // The backlog is not announced; reports start with what arrives after it.
    if (isBackfill && complete) Object.assign(updates, { [doneKey]: 1, reported_date: dueReportDate(timeZone, now) });

    const stamp = new Date(now).toISOString();
    // Reread rows get their own timestamp, so that they stay out of the daily count.
    const oldStamp = new Date(now - 1).toISOString();
    // Rows created by these inserts are the ones carrying this run's timestamps.
    const createdNow = 'SELECT COUNT(*) FROM vocabulary WHERE created_at = ?';
    const statements = [
      vocabularyHide(db, superseded),
      vocabularyInsert(db, oldEntries, oldStamp),
      vocabularyInsert(db, entries, stamp),
      db.prepare(`SELECT (${createdNow}) + (${createdNow}) AS count`).bind(stamp, oldStamp),
    ];
    const counted = statements.length;
    statements.push(vocabularySourceFill(db, [...oldEntries, ...entries]));
    statements.push(addState('skipped_total', '?', skipped));
    if (!isBackfill) {
      statements.push(addState('pending_added', `(${createdNow})`, stamp), addState('pending_skipped', '?', newSkipped));
    }
    const results = await commit(updates, statements);
    for (const { results: [row] } of results.slice(counted + 1, statements.length)) state.set(row.key, String(row.value));
    return { added: results[counted - 1].results[0].count, skipped, complete, covers };
  }

  /** Starts rereading the whole study channel for parser v3. Only the first request does so. */
  async function startReparse() {
    const channel = config.info;
    const marker = `reparsed_v3:${channel}`;
    if (state.has(marker)) return false;
    await commit({
      [marker]: 1,
      // A reread still running keeps its boundary, so old posts never count as new.
      [`reparse:${channel}`]: state.get(`reparse:${channel}`) || state.get(`info_cursor:${channel}`) || '0',
      [`info_cursor:${channel}`]: '',
      [`info_before:${channel}`]: '',
      [`info_top:${channel}`]: '',
      [`info_covers:${channel}`]: '',
      skipped_total: 0,
    });
    return true;
  }

  /** Posts the summary of a finished import. The stored copy makes a retry send the same message. */
  async function report(date) {
    let pending = JSON.parse(state.get('report_pending') || 'null');
    if (!pending) {
      const { count } = await db
        .prepare('SELECT COUNT(*) AS count FROM vocabulary WHERE posted_date = ? AND hidden = 0')
        .bind(date)
        .first();
      pending = {
        date,
        total: count,
        added: Number(state.get('pending_added') ?? 0),
        skipped: Number(state.get('pending_skipped') ?? 0),
        untranslated: await countPendingTranslations(db),
      };
      await commit({ report_pending: JSON.stringify(pending) });
    }
    await verifyChannel(config.report);
    const link = env.APP_ORIGIN ? `\n${env.APP_ORIGIN}/#/vocabulary` : '';
    await api('POST', `/channels/${config.report}/messages`, {
      content:
        (pending.untranslated
          ? `単語集に取り込んだゼニ。訳の補完待ちが${pending.untranslated}件あるゼニ（${pending.date}）\n`
          : `単語集の登録が完了したゼニ！（${pending.date}）\n`) +
        `この日の投稿: ${pending.total}件 / 前回の報告からの追加: ${pending.added}件 / 読み取れなかった行: ${pending.skipped}件ゼニ` +
        link,
      allowed_mentions: { parse: [] },
      nonce: `vocab-${pending.date}`,
      enforce_nonce: true,
    });
    await commit({ reported_date: pending.date, last_report_date: pending.date, report_pending: '' }, [
      addState('pending_added', '?', -pending.added),
      addState('pending_skipped', '?', -pending.skipped),
    ]);
  }

  return { state, commit, loadState, scanMentions, queueTarget, sendReply, importPage, startReparse, report };
}

/**
 * One bounded unit of work. `manual` always imports a page and never posts the daily report;
 * the scheduled run imports while backfilling and after 22:00. Steps fail independently.
 */
export async function runDiscord(env, { now = Date.now(), manual = false, messageId = null, reparse = false } = {}) {
  const config = readDiscordConfig(env);
  if (!config) return { status: 'disabled' };
  if (!env.DB) throw new HttpError(503, 'database_unavailable', 'The D1 binding "DB" is not configured.');
  const run = createRun(env, config, now);
  const lease = await env.DB.prepare(
    `INSERT INTO discord_state (key, value) VALUES ('lease', ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE CAST(value AS INTEGER) <= ?
     RETURNING key`,
  )
    .bind(String(now + LEASE_MS), now)
    .first();
  if (!lease) return { status: 'busy' };

  const result = { status: 'ok', vocabulary: null, replied: 0, reported: false, errors: [] };
  try {
    await run.loadState();
    if (Number(run.state.get('retry_at') ?? 0) > now) return { status: 'rate_limited' };

    const step = async (action) => {
      if (result.status === 'rate_limited') return false;
      try {
        await action();
        return true;
      } catch (error) {
        const code = error instanceof HttpError ? error.code : 'internal_error';
        result.status = code === 'discord_rate_limited' ? 'rate_limited' : 'error';
        result.errors.push(code);
        return false;
      }
    };

    const timeZone = resolveTimeZone(env.TIME_ZONE);
    // With the Gateway, or "false", nothing is scanned, so that one mention is never answered
    // twice. A message the owner names explicitly is still answered, and only that one.
    const isPolling = env.DISCORD_MENTIONS_ENABLED !== 'false' && env.DISCORD_GATEWAY_ENABLED !== 'true';
    if (isPolling) {
      if (messageId) await step(() => run.queueTarget(messageId));
      for (const channel of new Set([config.mention, config.info, config.report])) {
        await step(() => run.scanMentions(channel));
      }
      await step(async () => {
        result.replied = await run.sendReply();
      });
    } else if (messageId && (await step(() => run.queueTarget(messageId)))) {
      await step(async () => {
        result.replied = await run.sendReply(messageId);
      });
    }

    if (reparse) {
      await step(async () => {
        result.reparseStarted = await run.startReparse();
      });
    }

    const due = dueReportDate(timeZone, now);
    const isBackfilled = () => run.state.has(`backfilled:${config.info}`);
    const isDue = () => isBackfilled() && (run.state.get('reported_date') ?? '') < due;
    const isRereading = Boolean(run.state.get(`reparse:${config.info}`));
    let isFinished = false;
    if (manual || !isBackfilled() || isRereading || isDue()) {
      const imported = await step(async () => {
        result.vocabulary = await run.importPage(timeZone);
      });
      // Never announce completion while pages remain, after a failed write, or from a pass
      // that began before today's report time.
      isFinished = imported && result.vocabulary.complete && result.vocabulary.covers >= due;
    }

    // Separate from Discord: a model failure must not stop the import.
    try {
      result.translation = await translatePending(env, now);
      result.pendingTranslations = await countPendingTranslations(env.DB);
      if (result.translation?.failed) result.errors.push('translation_failed');
    } catch {
      result.errors.push('translation_failed');
    }
    if (result.errors.length > 0 && result.status === 'ok') result.status = 'error';

    if (!manual && isFinished && isDue() && Number(run.state.get('report_retry_at') ?? 0) <= now) {
      // Wait while missing translations are still being filled in; otherwise report the count.
      if (!(await isTranslationUnderWay(env, now))) {
        result.reported = await step(() => run.report(due));
        if (!result.reported) await run.commit({ report_retry_at: now + REPORT_RETRY_MS });
      }
    }
    return result;
  } finally {
    await env.DB.prepare("UPDATE discord_state SET value = '0' WHERE key = 'lease'").run();
  }
}

/** Progress of the import and reports. No identifiers, message text or token. */
export async function discordStatus(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM discord_state').all();
  const state = new Map(results.map(({ key, value }) => [key, value]));
  const { total } = await env.DB.prepare('SELECT COUNT(*) AS total FROM vocabulary WHERE hidden = 0').first();
  return {
    configured: Boolean(env.DISCORD_BOT_TOKEN),
    vocabulary: {
      backfillComplete: state.has(`backfilled:${env.DISCORD_INFO_CHANNEL_ID}`),
      total,
      skippedLines: Number(state.get('skipped_total') ?? 0),
      pendingTranslations: await countPendingTranslations(env.DB),
      reparsing: Boolean(state.get(`reparse:${env.DISCORD_INFO_CHANNEL_ID}`)),
    },
    lastReportDate: state.get('last_report_date') ?? null,
  };
}

/** Body of POST /api/discord/sync: {}, { "messageId": "..." } or { "reparse": true }. */
export function validateDiscordSync(input) {
  const isObject = input !== null && typeof input === 'object' && !Array.isArray(input);
  const isKnown = isObject && Object.keys(input).every((key) => key === 'messageId' || key === 'reparse');
  const id = isKnown ? input.messageId : undefined;
  const reparse = isKnown ? input.reparse : undefined;
  if (
    !isKnown ||
    (id !== undefined && (typeof id !== 'string' || !SNOWFLAKE_PATTERN.test(id))) ||
    (reparse !== undefined && typeof reparse !== 'boolean')
  ) {
    throw new HttpError(400, 'invalid_payload', 'Send {}, {"messageId": "<message id>"} or {"reparse": true}.');
  }
  return { messageId: id ?? null, reparse: reparse === true };
}
