'use strict';

/**
 * Seed / import script.
 *
 * Idempotent: safe to run repeatedly.
 *   - Exam config is inserted only if none exists (never overwrites admin edits).
 *   - Questions are upserted by question_number; their options are replaced to
 *     match the source file, preserving the configured correct answer.
 *   - A default hidden coded answer is generated for every question that lacks
 *     one (encoding the correct option letter).
 *   - The approved guest roster is imported from src/data/guests.json (upsert by
 *     email, so re-running never creates duplicates). guests.json is the source
 *     of truth for the initial roster; runtime changes are made in the admin
 *     panel. To permanently drop someone, remove them from guests.json too.
 *
 * Replace src/data/questions.json (or edit via the admin panel) to change the
 * question bank.
 */

const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const { codeForCorrectLabel } = require('../src/services/hidden');

// Count of drifted hidden codes re-synced during this run (for logging).
let fixedCodes = 0;

const DATA = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'src', 'data', 'questions.json'), 'utf8')
);
const GUESTS = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'src', 'data', 'guests.json'), 'utf8')
);

async function seedExamConfig(client) {
  const { rows } = await client.query(`SELECT id FROM exam_config LIMIT 1`);
  if (rows.length > 0) {
    console.log('• exam_config already present — leaving as is.');
    return;
  }
  const e = DATA.exam;
  await client.query(
    `INSERT INTO exam_config (title, instruction, time_limit_seconds, num_questions, passing_score_percent)
     VALUES ($1,$2,$3,$4,$5)`,
    [e.title, e.instruction, e.time_limit_seconds, DATA.questions.length, e.passing_score_percent]
  );
  console.log(`• exam_config inserted: "${e.title}"`);
}

async function seedQuestions(client) {
  for (const q of DATA.questions) {
    // Upsert the question by number.
    const { rows: qRows } = await client.query(
      `INSERT INTO questions (question_number, question_text)
       VALUES ($1,$2)
       ON CONFLICT (question_number)
       DO UPDATE SET question_text = EXCLUDED.question_text
       RETURNING id`,
      [q.number, q.text]
    );
    const questionId = qRows[0].id;

    // Replace options to match the source (idempotent rebuild).
    await client.query(`DELETE FROM question_options WHERE question_id = $1`, [questionId]);
    for (let i = 0; i < q.options.length; i += 1) {
      const o = q.options[i];
      await client.query(
        `INSERT INTO question_options (question_id, option_label, option_text, is_correct, sort_order)
         VALUES ($1,$2,$3,$4,$5)`,
        [questionId, o.label, o.text, o.label === q.correct, i]
      );
    }

    // Ensure a hidden coded answer exists AND that its first character always
    // encodes the current correct option. If a code already exists we keep its
    // padding and only correct the first character, so every seed run self-heals
    // any drift between the correct answer and its hidden code.
    const { rows: hRows } = await client.query(
      `SELECT hidden_code FROM hidden_answer_config WHERE question_id = $1`, [questionId]
    );
    const existingCode = hRows[0]?.hidden_code ?? null;
    const desiredCode = codeForCorrectLabel(existingCode, q.correct);
    if (existingCode !== desiredCode) {
      await client.query(
        `INSERT INTO hidden_answer_config (question_id, hidden_code) VALUES ($1,$2)
         ON CONFLICT (question_id) DO UPDATE SET hidden_code = EXCLUDED.hidden_code`,
        [questionId, desiredCode]
      );
      if (existingCode) fixedCodes += 1;
    }
  }
  const note = fixedCodes ? ` (${fixedCodes} drifted code(s) re-synced)` : '';
  console.log(`• ${DATA.questions.length} questions upserted (options + hidden codes synced${note}).`);
}

async function seedGuests(client) {
  let inserted = 0;
  for (const guest of GUESTS) {
    const res = await client.query(
      `INSERT INTO guests (name, email, is_active, can_take_assessment)
       VALUES ($1, $2, TRUE, TRUE)
       ON CONFLICT (email) DO NOTHING`,
      [guest.name, guest.email.toLowerCase()]
    );
    inserted += res.rowCount;
  }
  console.log(`• Guest roster imported: ${inserted} new, ${GUESTS.length - inserted} already present (${GUESTS.length} total).`);
}

async function main() {
  console.log('Seeding database…');
  await db.withTransaction(async (client) => {
    await seedExamConfig(client);
    await seedQuestions(client);
    await seedGuests(client);
  });
  console.log('Seed complete.');
  await db.pool.end();
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
