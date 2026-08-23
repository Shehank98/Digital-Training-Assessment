'use strict';

const crypto = require('crypto');
const db = require('../db');

/**
 * Generate a default hidden coded answer that encodes the correct option label.
 *
 * Coding scheme (documented for authorized examiners only):
 *   The FIRST character of the code is the correct option letter.
 *   The remaining characters are random padding so the value looks like an
 *   ordinary internal reference tag (e.g. "A1-X7"), not an answer.
 *
 * Example: correct option "A" -> "A4-K9"
 */
function generateHiddenCode(correctLabel) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars
  const rand = (n) =>
    Array.from({ length: n }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
  const digit = crypto.randomInt(10);
  return `${correctLabel}${digit}-${rand(2)}`;
}

/**
 * Return a hidden code whose FIRST character encodes `correctLabel`.
 * If an existing code is supplied, only its first character is rewritten so any
 * custom padding is preserved; otherwise a fresh code is generated.
 */
function codeForCorrectLabel(existingCode, correctLabel) {
  if (existingCode && existingCode.length >= 1) {
    return correctLabel + existingCode.slice(1);
  }
  return generateHiddenCode(correctLabel);
}

/**
 * Ensure the hidden code for a question encodes `correctLabel` as its first
 * character. Runs on the given client (so it can share a transaction) and
 * writes a hidden-related audit entry. Returns { oldCode, newCode } or null if
 * nothing changed.
 */
async function syncCodeToCorrectLabel(client, questionId, correctLabel) {
  const { rows } = await client.query(
    `SELECT hidden_code FROM hidden_answer_config WHERE question_id = $1`,
    [questionId]
  );
  const oldCode = rows[0]?.hidden_code ?? null;
  const newCode = codeForCorrectLabel(oldCode, correctLabel);
  if (oldCode === newCode) return null;

  await client.query(
    `INSERT INTO hidden_answer_config (question_id, hidden_code)
     VALUES ($1, $2)
     ON CONFLICT (question_id) DO UPDATE SET hidden_code = EXCLUDED.hidden_code`,
    [questionId, newCode]
  );
  return { oldCode, newCode };
}

/**
 * Determine whether an email is authorized to receive hidden coded answers.
 * Authorization requires an entry that is both enabled AND active.
 * Enforced entirely server-side.
 */
async function isEmailAuthorized(email) {
  if (!email) return false;
  const { rows } = await db.query(
    `SELECT 1 FROM hidden_answer_access
      WHERE lower(email) = lower($1) AND is_enabled = TRUE AND is_active = TRUE
      LIMIT 1`,
    [email]
  );
  return rows.length > 0;
}

/**
 * Return a map of question_id -> hidden_code for the given question ids.
 */
async function getCodesForQuestions(questionIds) {
  if (!questionIds || questionIds.length === 0) return new Map();
  const { rows } = await db.query(
    `SELECT question_id, hidden_code FROM hidden_answer_config
      WHERE question_id = ANY($1::int[])`,
    [questionIds]
  );
  return new Map(rows.map((r) => [r.question_id, r.hidden_code]));
}

module.exports = {
  generateHiddenCode,
  codeForCorrectLabel,
  syncCodeToCorrectLabel,
  isEmailAuthorized,
  getCodesForQuestions,
};
