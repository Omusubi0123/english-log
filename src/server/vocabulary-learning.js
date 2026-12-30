import { HttpError } from './validate.js';

// The owner's "known" check on a word. Top-level names share one scope in the bundle.

/** The body must be exactly {"learned": true} or {"learned": false}. */
export function validateVocabularyLearnedPatch(input) {
  const isValid =
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    Object.keys(input).join() === 'learned' &&
    typeof input.learned === 'boolean';
  if (!isValid) {
    throw new HttpError(400, 'invalid_payload', 'The request body failed validation.', {
      details: [{ path: '$.learned', message: 'must be the only property, and a boolean' }],
    });
  }
  return input.learned;
}

/** Returns null if there is no visible word with this id. */
export async function setVocabularyLearned(db, id, learned) {
  const row = await db
    .prepare('UPDATE vocabulary SET learned = ? WHERE id = ? AND hidden = 0 RETURNING id, learned')
    .bind(learned ? 1 : 0, id)
    .first();
  return row ? { id: row.id, learned: row.learned === 1 } : null;
}
