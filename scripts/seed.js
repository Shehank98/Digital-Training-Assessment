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
  let created = 0;
  for (const q of DATA.questions) {
    // NON-DESTRUCTIVE: a question is inserted only if it does not already exist.
    // Existing questions, their options, and their correct answers are left
    // exactly as they are, so admin edits made in the panel survive every
    // redeploy. (questions.json is the one-time initial import, not a source
    // that overwrites live data on each deploy.)
    const { rows: existing } = await client.query(
      `SELECT id FROM questions WHERE question_number = $1`, [q.number]
    );

    let questionId;
    if (existing.length === 0) {
      const ins = await client.query(
        `INSERT INTO questions (question_number, question_text) VALUES ($1,$2) RETURNING id`,
        [q.number, q.text]
      );
      questionId = ins.rows[0].id;
      for (let i = 0; i < q.options.length; i += 1) {
        const o = q.options[i];
        await client.query(
          `INSERT INTO question_options (question_id, option_label, option_text, is_correct, sort_order)
           VALUES ($1,$2,$3,$4,$5)`,
          [questionId, o.label, o.text, o.label === q.correct, i]
        );
      }
      created += 1;
    } else {
      questionId = existing[0].id;
    }

    // Ensure a hidden code exists and its first character matches the CURRENT
    // correct answer in the database (which an admin may have changed). We read
    // the correct option from the DB, not from questions.json, and keep any
    // existing padding.
    const { rows: correctRows } = await client.query(
      `SELECT option_label FROM question_options
        WHERE question_id = $1 AND is_correct = TRUE LIMIT 1`,
      [questionId]
    );
    const correctLabel = correctRows[0]?.option_label || q.correct;
    const { rows: hRows } = await client.query(
      `SELECT hidden_code FROM hidden_answer_config WHERE question_id = $1`, [questionId]
    );
    const existingCode = hRows[0]?.hidden_code ?? null;
    const desiredCode = codeForCorrectLabel(existingCode, correctLabel);
    if (existingCode !== desiredCode) {
      await client.query(
        `INSERT INTO hidden_answer_config (question_id, hidden_code) VALUES ($1,$2)
         ON CONFLICT (question_id) DO UPDATE SET hidden_code = EXCLUDED.hidden_code`,
        [questionId, desiredCode]
      );
      if (existingCode) fixedCodes += 1;
    }
  }
  const preserved = DATA.questions.length - created;
  const note = fixedCodes ? ` ${fixedCodes} hidden code(s) re-synced.` : '';
  console.log(`• Questions: ${created} newly seeded, ${preserved} already present and left untouched.${note}`);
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
