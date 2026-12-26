import { isValidDate } from '../shared/dates.js';

export const PHRASE_STATUSES = ['new', 'learned', 'later'];

export const LIMITS = {
  bodyBytes: 1024 * 1024,
  count: 10_000_000,
  corrections: 500,
  phrases: 200,
  issues: 20,
  category: 80,
  phrase: 500,
  example: 1000,
  text: 4000,
};

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
// Tab, LF and CR are allowed; every other control character is refused.
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = extra.details;
    this.headers = extra.headers;
  }
}

/** Key used to recognise the same English phrase regardless of case, quotes or end punctuation. */
export function normalizePhrase(text) {
  const base = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  return base.replace(/^["'\s]+|["'.,!?;:\s]+$/g, '') || base;
}

function createChecker() {
  const issues = [];
  const fail = (path, message) => {
    if (issues.length < LIMITS.issues) issues.push({ path, message });
  };

  return {
    issues,
    fail,

    object(value, path, required, optional = []) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        fail(path, 'must be a JSON object');
        return false;
      }
      for (const key of required) {
        if (!Object.hasOwn(value, key)) fail(`${path}.${key}`, 'is required');
      }
      for (const key of Object.keys(value)) {
        if (!required.includes(key) && !optional.includes(key)) {
          fail(`${path}.${key.slice(0, 60)}`, 'is not a known property');
        }
      }
      return true;
    },

    text(value, path, max, { allowEmpty = false } = {}) {
      if (value === undefined) return '';
      if (typeof value !== 'string') {
        fail(path, 'must be a string');
        return '';
      }
      const trimmed = value.trim();
      if (!allowEmpty && trimmed === '') fail(path, 'must not be empty');
      if (trimmed.length > max) fail(path, `must be at most ${max} characters`);
      if (CONTROL_CHARACTERS.test(trimmed)) fail(path, 'must not contain control characters');
      return trimmed;
    },

    id(value, path) {
      if (value === undefined) return '';
      if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
        fail(path, 'must be 1-128 characters of A-Z a-z 0-9 . _ : - and start with a letter or digit');
        return '';
      }
      return value;
    },

    count(value, path) {
      if (value === undefined) return 0;
      if (!Number.isSafeInteger(value) || value < 0 || value > LIMITS.count) {
        fail(path, `must be an integer from 0 to ${LIMITS.count}`);
        return 0;
      }
      return value;
    },

    list(value, path, max) {
      if (value === undefined) return [];
      if (!Array.isArray(value)) {
        fail(path, 'must be an array');
        return [];
      }
      if (value.length > max) {
        fail(path, `must contain at most ${max} items`);
        return [];
      }
      return value;
    },

    uniqueIds(items, path) {
      const seen = new Set();
      items.forEach((item, index) => {
        if (item.id && seen.has(item.id)) fail(`${path}[${index}].id`, 'must be unique within the request');
        seen.add(item.id);
      });
    },

    finish() {
      if (issues.length > 0) {
        throw new HttpError(400, 'invalid_payload', 'The request body failed validation.', { details: issues });
      }
    },
  };
}

export function validateDaily(input, { latestDate }) {
  const check = createChecker();
  const isObject = check.object(input, '$', [
    'date',
    'wordCount',
    'reviewedMessages',
    'correctedMessages',
    'summary',
    'coverage',
    'corrections',
    'phrases',
  ]);
  if (!isObject) check.finish();

  if (input.date !== undefined) {
    if (!isValidDate(input.date)) check.fail('$.date', 'must be a real calendar date in YYYY-MM-DD format');
    else if (input.date > latestDate) check.fail('$.date', `must not be later than ${latestDate}`);
  }
  if (input.coverage !== undefined && input.coverage !== 'complete' && input.coverage !== 'partial') {
    check.fail('$.coverage', "must be 'complete' or 'partial'");
  }

  const corrections = check.list(input.corrections, '$.corrections', LIMITS.corrections).map((item, index) => {
    const path = `$.corrections[${index}]`;
    if (!check.object(item, path, ['id', 'original', 'corrected', 'reason', 'category'])) return {};
    const correction = {
      id: check.id(item.id, `${path}.id`),
      original: check.text(item.original, `${path}.original`, LIMITS.text),
      corrected: check.text(item.corrected, `${path}.corrected`, LIMITS.text),
      reason: check.text(item.reason, `${path}.reason`, LIMITS.text),
      category: check.text(item.category, `${path}.category`, LIMITS.category),
    };
    if (correction.original !== '' && correction.original === correction.corrected) {
      check.fail(`${path}.corrected`, 'must differ from original');
    }
    return correction;
  });
  check.uniqueIds(corrections, '$.corrections');

  const phrases = check.list(input.phrases, '$.phrases', LIMITS.phrases).map((item, index) => {
    const path = `$.phrases[${index}]`;
    if (!check.object(item, path, ['id', 'japanese', 'english', 'category'], ['example'])) return {};
    return {
      id: check.id(item.id, `${path}.id`),
      japanese: check.text(item.japanese, `${path}.japanese`, LIMITS.phrase),
      english: check.text(item.english, `${path}.english`, LIMITS.phrase),
      category: check.text(item.category, `${path}.category`, LIMITS.category),
      example: check.text(item.example, `${path}.example`, LIMITS.example, { allowEmpty: true }) || null,
    };
  });
  check.uniqueIds(phrases, '$.phrases');

  const daily = {
    date: input.date,
    wordCount: check.count(input.wordCount, '$.wordCount'),
    reviewedMessages: check.count(input.reviewedMessages, '$.reviewedMessages'),
    correctedMessages: check.count(input.correctedMessages, '$.correctedMessages'),
    summary: check.text(input.summary, '$.summary', LIMITS.text, { allowEmpty: true }),
    coverage: input.coverage,
    corrections,
    phrases,
  };
  if (daily.correctedMessages > daily.reviewedMessages) {
    check.fail('$.correctedMessages', 'must not exceed reviewedMessages');
  }
  if (corrections.length > 0 && daily.correctedMessages === 0) {
    check.fail('$.correctedMessages', 'must be at least 1 when corrections are present');
  }
  check.finish();
  return daily;
}

export function validatePhrasePatch(input) {
  const check = createChecker();
  if (check.object(input, '$', ['status']) && input.status !== undefined && !PHRASE_STATUSES.includes(input.status)) {
    check.fail('$.status', `must be one of: ${PHRASE_STATUSES.join(', ')}`);
  }
  check.finish();
  return input.status;
}
