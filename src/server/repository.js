import { HttpError, normalizePhrase } from './validate.js';

// Lists are bound as a single JSON parameter and expanded with json_each(), which
// keeps every request to a handful of statements whatever the number of items.

const DAY_COLUMNS = 'date, word_count, reviewed_messages, corrected_messages, summary, coverage, updated_at';
const PHRASE_COLUMNS = 'id, english, japanese, category, example, status, date_added, status_updated_at';

function toDay(row) {
  return {
    date: row.date,
    wordCount: row.word_count,
    reviewedMessages: row.reviewed_messages,
    correctedMessages: row.corrected_messages,
    summary: row.summary,
    coverage: row.coverage,
    updatedAt: row.updated_at,
  };
}

function toCorrection(row) {
  return {
    id: row.id,
    original: row.original,
    corrected: row.corrected,
    reason: row.reason,
    category: row.category,
  };
}

function toPhrase(row) {
  return {
    id: row.id,
    english: row.english,
    japanese: row.japanese,
    category: row.category,
    example: row.example,
    status: row.status,
    dateAdded: row.date_added,
    statusUpdatedAt: row.status_updated_at,
  };
}

function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[key])) groups.set(row[key], []);
    groups.get(row[key]).push(row);
  }
  return groups;
}

export async function listDays(db) {
  const [days, categories] = await db.batch([
    db.prepare(`SELECT ${DAY_COLUMNS} FROM days ORDER BY date`),
    db.prepare(
      `SELECT day_date, category, COUNT(*) AS count FROM corrections
       GROUP BY day_date, category ORDER BY day_date, count DESC, category`,
    ),
  ]);
  const byDate = groupBy(categories.results, 'day_date');
  return days.results.map((row) => {
    const counts = (byDate.get(row.date) ?? []).map(({ category, count }) => ({ category, count }));
    return {
      ...toDay(row),
      correctionCount: counts.reduce((sum, item) => sum + item.count, 0),
      categories: counts,
    };
  });
}

export async function getDaily(db, date) {
  const [days, corrections, phrases] = await db.batch([
    db.prepare(`SELECT ${DAY_COLUMNS} FROM days WHERE date = ?`).bind(date),
    db.prepare('SELECT * FROM corrections WHERE day_date = ? ORDER BY position').bind(date),
    db.prepare(`SELECT ${PHRASE_COLUMNS} FROM phrases WHERE date_added = ? ORDER BY created_at, id`).bind(date),
  ]);
  if (days.results.length === 0) return null;
  return {
    ...toDay(days.results[0]),
    corrections: corrections.results.map(toCorrection),
    phrases: phrases.results.map(toPhrase),
  };
}

export async function listPhrases(db) {
  const { results } = await db
    .prepare(`SELECT ${PHRASE_COLUMNS} FROM phrases ORDER BY date_added DESC, created_at DESC, id`)
    .all();
  return results.map(toPhrase);
}

export async function setPhraseStatus(db, id, status, now) {
  const row = await db
    .prepare(
      `UPDATE phrases SET status = ?, status_updated_at = ? WHERE id = ? RETURNING ${PHRASE_COLUMNS}`,
    )
    .bind(status, now, id)
    .first();
  return row ? toPhrase(row) : null;
}

/**
 * Decides which phrase rows to insert and which to update.
 *
 * - The same normalized English text always resolves to the row that already has it.
 * - Reusing an id on the same date edits that phrase.
 * - Reusing an id on another date with other text is a new phrase, never an
 *   overwrite of the older one; it is stored as `<id>@<date>`.
 */
export function planPhrases(existingRows, phrases, date) {
  const byId = new Map();
  const byKey = new Map();
  for (const row of existingRows) {
    const entry = { id: row.id, key: row.normalized, dateAdded: row.date_added };
    byId.set(entry.id, entry);
    byKey.set(entry.key, entry);
  }

  const inserts = [];
  const updates = [];
  const renamedIds = [];
  const claimed = new Set();
  const seenKeys = new Set();

  for (const phrase of phrases) {
    const key = normalizePhrase(phrase.english);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const alternateId = `${phrase.id}@${date}`;
    const match = byKey.get(key);
    if (match) {
      claimed.add(match.id);
      updates.push({
        ...phrase,
        id: match.id,
        normalized: key,
        own: match.id === phrase.id || match.id === alternateId ? 1 : 0,
        dateAdded: match.dateAdded < date ? match.dateAdded : date,
      });
      continue;
    }

    const targetId = [phrase.id, alternateId].find((id) => {
      const entry = byId.get(id);
      return !entry || (entry.dateAdded === date && !claimed.has(id));
    });
    if (!targetId) {
      throw new HttpError(409, 'phrase_id_conflict', 'A phrase id is already used by a different phrase.');
    }

    claimed.add(targetId);
    const previous = byId.get(targetId);
    const entry = { id: targetId, key, dateAdded: date };
    if (previous) {
      byKey.delete(previous.key);
      renamedIds.push(targetId);
      updates.push({ ...phrase, id: targetId, normalized: key, own: 1, dateAdded: date });
    } else {
      inserts.push({ ...phrase, id: targetId, normalized: key });
    }
    byId.set(targetId, entry);
    byKey.set(key, entry);
  }

  return { inserts, updates, renamedIds };
}

/** Replaces one day and merges its phrases in a single transaction. */
export async function saveDaily(db, daily, now) {
  const { date, corrections, phrases } = daily;
  const keys = phrases.map((phrase) => normalizePhrase(phrase.english));
  const ids = phrases.flatMap((phrase) => [phrase.id, `${phrase.id}@${date}`]);

  const [existingDay, existingPhrases] = await db.batch([
    db.prepare('SELECT date FROM days WHERE date = ?').bind(date),
    db
      .prepare(
        `SELECT id, normalized, date_added FROM phrases
         WHERE normalized IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(keys), JSON.stringify(ids)),
  ]);
  const plan = planPhrases(existingPhrases.results, phrases, date);

  const statements = [
    db
      .prepare(
        `INSERT INTO days (date, word_count, reviewed_messages, corrected_messages, summary, coverage, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (date) DO UPDATE SET
           word_count = excluded.word_count,
           reviewed_messages = excluded.reviewed_messages,
           corrected_messages = excluded.corrected_messages,
           summary = excluded.summary,
           coverage = excluded.coverage,
           updated_at = excluded.updated_at`,
      )
      .bind(
        date,
        daily.wordCount,
        daily.reviewedMessages,
        daily.correctedMessages,
        daily.summary,
        daily.coverage,
        now,
        now,
      ),
    db.prepare('DELETE FROM corrections WHERE day_date = ?').bind(date),
  ];

  if (corrections.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO corrections (day_date, id, position, original, corrected, reason, category)
           SELECT ?, json_extract(j.value, '$.id'), j.key, json_extract(j.value, '$.original'),
             json_extract(j.value, '$.corrected'), json_extract(j.value, '$.reason'),
             json_extract(j.value, '$.category')
           FROM json_each(?) AS j`,
        )
        .bind(date, JSON.stringify(corrections)),
    );
  }

  if (plan.renamedIds.length > 0) {
    // Release old keys first so that phrases may exchange texts without tripping UNIQUE.
    statements.push(
      db
        .prepare('UPDATE phrases SET normalized = char(1) || id WHERE id IN (SELECT value FROM json_each(?))')
        .bind(JSON.stringify(plan.renamedIds)),
    );
  }

  if (plan.updates.length > 0) {
    statements.push(
      db
        .prepare(
          `UPDATE phrases SET
             normalized = json_extract(j.value, '$.normalized'),
             english = CASE json_extract(j.value, '$.own') WHEN 1 THEN json_extract(j.value, '$.english') ELSE phrases.english END,
             japanese = CASE json_extract(j.value, '$.own') WHEN 1 THEN json_extract(j.value, '$.japanese') ELSE phrases.japanese END,
             category = CASE json_extract(j.value, '$.own') WHEN 1 THEN json_extract(j.value, '$.category') ELSE phrases.category END,
             example = CASE json_extract(j.value, '$.own')
               WHEN 1 THEN COALESCE(json_extract(j.value, '$.example'), phrases.example)
               ELSE COALESCE(phrases.example, json_extract(j.value, '$.example')) END,
             date_added = json_extract(j.value, '$.dateAdded'),
             updated_at = ?
           FROM json_each(?) AS j
           WHERE phrases.id = json_extract(j.value, '$.id')`,
        )
        .bind(now, JSON.stringify(plan.updates)),
    );
  }

  if (plan.inserts.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO phrases (id, normalized, english, japanese, category, example, status, date_added, created_at, updated_at)
           SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.normalized'),
             json_extract(j.value, '$.english'), json_extract(j.value, '$.japanese'),
             json_extract(j.value, '$.category'), json_extract(j.value, '$.example'), 'new', ?, ?, ?
           FROM json_each(?) AS j`,
        )
        .bind(date, now, now, JSON.stringify(plan.inserts)),
    );
  }

  await db.batch(statements);
  return {
    date,
    created: existingDay.results.length === 0,
    corrections: corrections.length,
    phrasesAdded: plan.inserts.length,
    phrasesMatched: phrases.length - plan.inserts.length,
  };
}

/** Full backup. `days` entries are valid POST /api/daily bodies. */
export async function exportAll(db) {
  const [days, corrections, phraseRows] = await db.batch([
    db.prepare(`SELECT ${DAY_COLUMNS} FROM days ORDER BY date`),
    db.prepare('SELECT * FROM corrections ORDER BY day_date, position'),
    db.prepare(`SELECT ${PHRASE_COLUMNS} FROM phrases ORDER BY date_added, created_at, id`),
  ]);
  const correctionsByDate = groupBy(corrections.results, 'day_date');
  const phrasesByDate = groupBy(phraseRows.results, 'date_added');

  return {
    days: days.results.map((row) => {
      const { updatedAt, ...day } = toDay(row);
      const usedIds = new Set();
      return {
        ...day,
        corrections: (correctionsByDate.get(row.date) ?? []).map(toCorrection),
        phrases: (phrasesByDate.get(row.date) ?? []).map((phrase) => {
          let id = phrase.id.split('@')[0];
          while (usedIds.has(id)) id += '-2';
          usedIds.add(id);
          const item = { id, japanese: phrase.japanese, english: phrase.english, category: phrase.category };
          return phrase.example ? { ...item, example: phrase.example } : item;
        }),
      };
    }),
    phrases: phraseRows.results.map(toPhrase),
  };
}
