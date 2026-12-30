import { todayInZone } from '../shared/dates.js';

// Vocabulary notes: parsing of the owner's own posts, and their storage. Separate from the
// daily phrases. Whole messages are never stored, only the individual learning lines.

const VOCABULARY_SIDE_LIMIT = 500;
// Bulleted or numbered list items.
const BULLET_PATTERN = /^\s*(?:[-*•‣◦]\s+|[・－–—]\s*|\d{1,3}(?:[.)]\s+|[．）、]\s*)|[①-⑳]\s*)/;
// Headings, quotes and tables are not notes.
const NOT_A_NOTE_PATTERN = /^\s*(?:#|>|\||-#)/;
// Without a list marker a line must also look like a short note rather than prose or a label.
const LOOSE_ENGLISH_WORDS = 12;
const LOOSE_JAPANESE_LIMIT = 60;
const SENTENCE_BREAK_PATTERN = /[.!?。！？]\s*\S/;
const LABEL_PATTERN = /^(?:note|memo|todo|ps|fyi|re|q|a|メモ|参考|補足|注|注意|例|日時|日付|場所|件名|結論)$/i;
// Not 'ー' or '〜': both also appear beside plain English.
const JAPANESE_PATTERN = /[\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}々]/u;
// Links, Discord mention or emoji markup, and control characters.
const UNPARSEABLE_PATTERN = /:\/\/|\bwww\.|<(?:@|#|t:|a?:)|[\u0000-\u0008\u000b-\u001f\u007f]/;

// Wrong examples, supplements and asides are notes, never vocabulary.
// "×" between numbers or one-letter variables is multiplication, not a wrong mark.
const WRONG_MARK = '(?:(?!(?<=(?:\\d|\\b[A-Za-z])\\s?)×\\s?(?:\\d|[A-Za-z]\\b))×|[✕✖✗✘❌])';
const WRONG_LINE_PATTERN = new RegExp(
  `^(?:${WRONG_MARK}|NG\\s*[:：]|誤\\s*[:：]|※)|は\\s*(?:誤り|間違い|不自然|NG)(?:です)?[。.]?$`,
);
const WRONG_PARENS_PATTERN = new RegExp(
  `[（(][^（）()]*(?:${WRONG_MARK}|\\bNG\\b|誤\\s*[:：]|は\\s*(?:誤り|間違い))[^（）()]*[）)]`,
  'g',
);
// A wrong example without parentheses runs to the end of the line or to the next "correct" mark.
const WRONG_TAIL_PATTERN = new RegExp(`(?:${WRONG_MARK}|NG\\s*[:：])[^○⭕◯✓✔]*`, 'g');
const ASIDE_PATTERN = /^(?:補足|メモ|参考|ニュアンス|note|memo|注意|注|例文|例|ex|e\.g\.)\s*[:：)）]\s*/i;
const ALWAYS_ASIDE_PATTERN = /^(?:補足|メモ|参考|ニュアンス|note|memo)/i;
// Inside an indented group, a Japanese side like this names the case, not the meaning.
const CASE_LABEL_PATTERN = /(?:場合|ケース)\s*[A-ZＡ-Ｚ0-9０-９①-⑳]?$|^パターン\s*\S{0,3}$/;
const ANNOTATION_PATTERN = /\s*[（(][^（）()]*[\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}々][^（）()]*[）)]/gu;

/** Returns [left, right] for the single unambiguous separator, or null. */
function splitPair(text) {
  const wide = [...text.matchAll(/：/g)];
  // A colon between digits is a time or a ratio, not a separator.
  const found = wide.length > 0 ? wide : [...text.matchAll(/(?<!\d):|:(?!\d)/g)];
  if (found.length !== 1) return null;
  const at = found[0].index;
  return [text.slice(0, at).trim(), text.slice(at + 1).trim()];
}

function isEnglishSide(text) {
  return /[A-Za-z]/.test(text) && !JAPANESE_PATTERN.test(text);
}

function toPair(left, right) {
  if (isEnglishSide(left) && JAPANESE_PATTERN.test(right)) return { english: left, japanese: right };
  if (JAPANESE_PATTERN.test(left) && isEnglishSide(right)) return { english: right, japanese: left };
  return null;
}

/** Removes inline Markdown. Struck-through text is kept as a wrong example. */
function stripMarkdown(text) {
  return text
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '（× $1）')
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '$1')
    .replace(/(?<![A-Za-z0-9_])__(?=\S)(.+?)(?<=\S)__(?![A-Za-z0-9_])/g, '$1')
    .replace(/(?<![A-Za-z0-9*])\*(?=[^\s*])([^*]+?)(?<=[^\s*])\*(?![A-Za-z0-9*])/g, '$1')
    .replace(/(?<![A-Za-z0-9_])_(?=[^\s_])([^_]+?)(?<=[^\s_])_(?![A-Za-z0-9_])/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    // A marker left without its partner; "2**8" is kept.
    .replace(/(?<![0-9A-Za-z])\*\*|\*\*(?![0-9A-Za-z])/g, '')
    .trim();
}

/** Takes wrong examples out of a line, so that they can never be stored as correct. */
function separateWrong(text) {
  const wrong = [];
  const take = (match) => {
    wrong.push(match.replace(/^[（(]|[）)]$/g, '').trim());
    return ' ';
  };
  const clean = text
    .replace(WRONG_PARENS_PATTERN, take)
    .replace(WRONG_TAIL_PATTERN, take)
    .replace(/[○⭕◯✓✔]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\s、,;／/→]+$/, '')
    .trim();
  return { clean, wrong };
}

/** Moves Japanese annotations such as （動詞） out of an English phrase. */
function separateAnnotation(text) {
  const clean = text.replace(ANNOTATION_PATTERN, '').trim();
  return clean !== text && isEnglishSide(clean) ? { clean, annotation: text } : { clean: text, annotation: null };
}

function looksLikeProse(sides) {
  return sides.some(
    (side) =>
      (JAPANESE_PATTERN.test(side) ? side.length > LOOSE_JAPANESE_LIMIT : side.split(/\s+/).length > LOOSE_ENGLISH_WORDS) ||
      SENTENCE_BREAK_PATTERN.test(side) ||
      LABEL_PATTERN.test(side),
  );
}

const joinNotes = (notes) => [...new Set(notes.filter(Boolean))].join(' / ').slice(0, VOCABULARY_SIDE_LIMIT) || null;

/** The pair the first parser would have stored for a line, to find rows it made from headings. */
function legacyPair({ text, isBullet }) {
  const unbold = (value) => {
    const match = /^\*\*(.+)\*\*$/.exec(value);
    return match && !match[1].includes('**') ? match[1].trim() : value;
  };
  const sides = splitPair(unbold(text));
  if (!sides) return null;
  const [left, right] = sides.map(unbold);
  if (left.includes('**') || right.includes('**')) return null;
  const pair = toPair(left, right);
  return pair && (isBullet || !looksLikeProse([left, right])) ? pair : null;
}

/** What one line is by itself: an entry (maybe one-sided), a note, or nothing to keep. */
function readLine(line, isGrouped) {
  const { raw, text, isBullet } = line;
  const isMeantAsPair = /[:：]/.test(text) && JAPANESE_PATTERN.test(text);
  const skip = { type: 'skip', isCounted: isBullet || isMeantAsPair };
  if (NOT_A_NOTE_PATTERN.test(raw) || UNPARSEABLE_PATTERN.test(text)) return skip;

  const plain = stripMarkdown(text);
  const note = { type: 'note', note: plain };
  if (WRONG_LINE_PATTERN.test(plain) || /^[（(][^（）()]*[）)]$/.test(plain)) return note;
  const aside = ASIDE_PATTERN.exec(plain);
  if (aside) {
    // "- 注意：caution" is vocabulary; "例：He did it." is an example.
    const rest = plain.slice(aside[0].length);
    const isWord =
      isBullet && !ALWAYS_ASIDE_PATTERN.test(plain) && rest.split(/\s+/).length <= 3 && !/[.!?。]$/.test(rest);
    if (!isWord) return note;
  }

  const { clean, wrong } = separateWrong(plain);
  if (!/[A-Za-z]/.test(clean) && !JAPANESE_PATTERN.test(clean)) return wrong.length > 0 ? note : skip;
  const notes = [...wrong];
  // The language the owner did not know: the left side of a pair, or the only side written.
  const entry = (english, japanese, sourceLanguage) => ({ type: 'entry', english, japanese, sourceLanguage, notes });

  let value = clean;
  const sides = splitPair(clean);
  if (sides) {
    const [left, right] = sides;
    if (!left || !right) {
      value = left || right;
    } else {
      const [first, second] = [separateAnnotation(left), separateAnnotation(right)];
      const pair = toPair(first.clean, second.clean);
      if (pair) {
        if (!isBullet && looksLikeProse([left, right])) return skip;
        notes.push(first.annotation, second.annotation);
        if (isGrouped && CASE_LABEL_PATTERN.test(pair.japanese)) {
          notes.push(`場合の区別: ${pair.japanese}`);
          // The label names the case, so only the phrase says which language was looked up.
          return entry(pair.english, '', 'en');
        }
        return entry(pair.english, pair.japanese, first.clean === pair.english ? 'en' : 'ja');
      }
    }
  }

  // One language only, or too doubtful to split: the line is kept as it is.
  if (!value || (!isBullet && looksLikeProse([value]))) return skip;
  const { clean: phrase, annotation } = separateAnnotation(value);
  notes.push(annotation);
  if (!JAPANESE_PATTERN.test(phrase)) return entry(phrase, '', 'en');
  // Both languages around a separator that could not be split: which was looked up is not clear.
  const isMixed = /[:：]/.test(phrase) && /[A-Za-z]/.test(phrase);
  return entry('', phrase, isMixed ? 'unknown' : 'ja');
}

/**
 * Reads one entry per line. A line with only one language is stored with the other side empty;
 * nothing is translated here. A line with indented items below it is a heading for them, not an
 * entry of its own, and is returned in `superseded` if the first parser would have stored it.
 */
export function parseVocabulary(content) {
  const lines = [];
  let isCode = false;
  String(content)
    .split(/\r?\n/)
    .forEach((raw, lineIndex) => {
      if (raw.trim().startsWith('```')) {
        isCode = !isCode;
        return;
      }
      if (isCode) return;
      const bullet = BULLET_PATTERN.exec(raw);
      const text = raw.slice(bullet?.[0].length ?? 0).trim();
      if (text === '') return;
      const indent = /^\s*/.exec(raw)[0].replace(/\t/g, '    ').length;
      lines.push({ raw, text, lineIndex, indent, isBullet: Boolean(bullet) });
    });

  const pairs = [];
  const superseded = [];
  let skipped = 0;
  let groups = [];
  let previous = null;
  lines.forEach((line, at) => {
    groups = groups.filter((group) => line.indent > group.indent);
    let isParent = false;
    for (let next = at + 1; !isParent && next < lines.length && lines[next].indent > line.indent; next += 1) {
      isParent = lines[next].isBullet && readLine(lines[next], true).type === 'entry';
    }
    // "今日の表現：" directly above a list is its title.
    const isTitle = !line.isBullet && /[:：]$/.test(line.text) && Boolean(lines[at + 1]?.isBullet);
    if (isParent || isTitle) {
      const legacy = isParent ? legacyPair(line) : null;
      if (legacy) superseded.push({ ...legacy, lineIndex: line.lineIndex });
      const label = stripMarkdown(line.text).replace(/[:：]\s*$/, '');
      if (!UNPARSEABLE_PATTERN.test(label)) groups.push({ indent: line.indent, label });
      previous = null;
      return;
    }

    const read = readLine(line, groups.length > 0);
    if (read.type === 'skip') {
      if (read.isCounted) skipped += 1;
      return;
    }
    if (read.type === 'note') {
      if (previous) previous.note = joinNotes([previous.note, read.note]);
      else skipped += 1;
      return;
    }
    const { english, japanese, sourceLanguage, notes } = read;
    if (english.length > VOCABULARY_SIDE_LIMIT || japanese.length > VOCABULARY_SIDE_LIMIT) {
      skipped += 1;
      return;
    }
    // The heading is kept only where the line cannot be understood or translated without it.
    if ((!english || !japanese) && groups.length > 0) notes.push(`見出し: ${groups.at(-1).label}`);
    previous = { english, japanese, sourceLanguage, note: joinNotes(notes), lineIndex: line.lineIndex };
    pairs.push(previous);
  });
  return { pairs, skipped, superseded };
}

function vocabularyKey(english, japanese) {
  const fold = (text) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(/[\s.。!]+$/, '');
  return `${fold(english)}\n${fold(japanese)}`;
}

/** The entries of one message, dated by when it was posted in the given zone. */
export function vocabularyEntries(message, channelId, timeZone) {
  const posted = new Date(message.timestamp);
  const { pairs, skipped, superseded } = parseVocabulary(message.content);
  const entries = pairs.map(({ english, japanese, sourceLanguage, note, lineIndex }) => ({
    id: `${channelId}:${message.id}:${lineIndex}`,
    pairKey: vocabularyKey(english, japanese),
    english,
    japanese,
    sourceLanguage,
    note,
    date: todayInZone(timeZone, posted),
    postedAt: posted.toISOString(),
    channelId,
    messageId: message.id,
    lineIndex,
  }));
  return {
    entries,
    skipped,
    superseded: superseded.map(({ english, japanese, lineIndex }) => ({
      pairKey: vocabularyKey(english, japanese),
      channelId,
      messageId: message.id,
      lineIndex,
    })),
  };
}

/** SQL for two observations of one word: 'unknown' yields, and differing directions make 'both'. */
function mergedSource(stored, seen) {
  return `CASE WHEN ${seen} = 'unknown' OR ${seen} = ${stored} THEN ${stored}
    WHEN ${stored} = 'unknown' THEN ${seen} ELSE 'both' END`;
}

/**
 * Idempotent. A repeated pair keeps its earliest date and gains only a missing note or a
 * direction it was also written in; a repeated line changes nothing. A hidden heading row comes
 * back if the pair is also a real entry.
 */
export function vocabularyInsert(db, entries, now) {
  const moves = '(excluded.posted_at < vocabulary.posted_at OR vocabulary.hidden = 1)';
  const source = ['posted_date', 'posted_at', 'channel_id', 'message_id', 'line_index']
    .map((column) => `${column} = CASE WHEN ${moves} THEN excluded.${column} ELSE vocabulary.${column} END`)
    .join(', ');
  const direction = mergedSource('vocabulary.source_language', 'excluded.source_language');
  return db
    .prepare(
      `INSERT INTO vocabulary (id, pair_key, english, japanese, note, posted_date, posted_at, channel_id, message_id, line_index, source_language, created_at)
       SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.pairKey'), json_extract(j.value, '$.english'),
         json_extract(j.value, '$.japanese'), json_extract(j.value, '$.note'), json_extract(j.value, '$.date'),
         json_extract(j.value, '$.postedAt'), json_extract(j.value, '$.channelId'),
         json_extract(j.value, '$.messageId'), json_extract(j.value, '$.lineIndex'),
         COALESCE(json_extract(j.value, '$.sourceLanguage'), 'unknown'), ?
       FROM json_each(?) AS j WHERE true
       ON CONFLICT (pair_key) DO UPDATE SET ${source}, hidden = 0, note = COALESCE(vocabulary.note, excluded.note),
           source_language = ${direction}
         WHERE ${moves} OR (vocabulary.note IS NULL AND excluded.note IS NOT NULL)
           OR vocabulary.source_language <> ${direction}
       ON CONFLICT DO NOTHING`,
    )
    .bind(now, JSON.stringify(entries));
}

/**
 * Gives a direction to a row that has none and came from one of these lines, even where the
 * line now reads as a different pair. Nothing else of the row changes.
 */
export function vocabularySourceFill(db, entries) {
  return db
    .prepare(
      `UPDATE vocabulary SET source_language = json_extract(j.value, '$.sourceLanguage')
       FROM json_each(?) AS j
       WHERE vocabulary.source_language = 'unknown' AND json_extract(j.value, '$.sourceLanguage') IS NOT NULL
         AND (vocabulary.id = json_extract(j.value, '$.id')
           OR (vocabulary.channel_id = json_extract(j.value, '$.channelId')
             AND vocabulary.message_id = json_extract(j.value, '$.messageId')
             AND vocabulary.line_index = json_extract(j.value, '$.lineIndex')))`,
    )
    .bind(JSON.stringify(entries));
}

/** Hides, never deletes, rows that came from exactly these heading lines. */
export function vocabularyHide(db, superseded) {
  return db
    .prepare(
      `UPDATE vocabulary SET hidden = 1 WHERE EXISTS (SELECT 1 FROM json_each(?) AS j
         WHERE json_extract(j.value, '$.channelId') = vocabulary.channel_id
           AND json_extract(j.value, '$.messageId') = vocabulary.message_id
           AND json_extract(j.value, '$.lineIndex') = vocabulary.line_index
           AND json_extract(j.value, '$.pairKey') = vocabulary.pair_key)`,
    )
    .bind(JSON.stringify(superseded));
}

export async function listVocabulary(db) {
  const { results } = await db
    .prepare(
      `SELECT id, english, japanese, note, usage_note, translation_generated, posted_date, channel_id, message_id, line_index,
         source_language, learned
       FROM vocabulary WHERE hidden = 0
       ORDER BY posted_date DESC, posted_at DESC, message_id DESC, line_index`,
    )
    .all();
  return results.map((row) => ({
    id: row.id,
    english: row.english,
    japanese: row.japanese,
    note: row.note,
    usageNote: row.usage_note,
    translationGenerated: row.translation_generated,
    date: row.posted_date,
    sourceLanguage: row.source_language,
    learned: row.learned === 1,
    channelId: row.channel_id,
    messageId: row.message_id,
    lineIndex: row.line_index,
  }));
}
