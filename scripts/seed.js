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
 *   - Sample guests / hidden-access rows are inserted ONLY when those tables are
 *     empty, so a real guest list is never clobbered.
 *
 * Replace src/data/questions.json (or edit via the admin panel) to change the
 * question bank.
 */

const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const { generateHiddenCode } = require('../src/services/hidden');

const DATA = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'src', 'data', 'questions.json'), 'utf8')
);

// Optional sample data — for first-run testing only. Remove or replace freely.
const SAMPLE_GUESTS = [
  { name: 'John Silva', email: 'john@example.com', identifier: 'G-001', is_active: true, can_take_assessment: true },
  { name: 'Jane Perera', email: 'jane@example.com', identifier: 'G-002', is_active: true, can_take_assessment: true },
];
const SAMPLE_HIDDEN_ACCESS = [
  { name: 'John Silva', email: 'john@example.com', is_enabled: true, is_active: true },
];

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

    // Ensure a hidden coded answer exists (encodes the correct option letter).
    const { rows: hRows } = await client.query(
      `SELECT id FROM hidden_answer_config WHERE question_id = $1`, [questionId]
    );
    if (hRows.length === 0) {
      await client.query(
        `INSERT INTO hidden_answer_config (question_id, hidden_code) VALUES ($1,$2)`,
        [questionId, generateHiddenCode(q.correct)]
      );
    }
  }
  console.log(`• ${DATA.questions.length} questions upserted (options + hidden codes ensured).`);
}

async function seedSamples(client) {
  const { rows: g } = await client.query(`SELECT COUNT(*)::int AS c FROM guests`);
  if (g[0].c === 0) {
    for (const guest of SAMPLE_GUESTS) {
      await client.query(
        `INSERT INTO guests (name, email, identifier, is_active, can_take_assessment)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [guest.name, guest.email, guest.identifier, guest.is_active, guest.can_take_assessment]
      );
    }
    console.log(`• Inserted ${SAMPLE_GUESTS.length} sample guests (table was empty).`);
  } else {
    console.log('• guests table not empty — skipping sample guests.');
  }

  const { rows: h } = await client.query(`SELECT COUNT(*)::int AS c FROM hidden_answer_access`);
  if (h[0].c === 0) {
    for (const acc of SAMPLE_HIDDEN_ACCESS) {
      await client.query(
        `INSERT INTO hidden_answer_access (name, email, is_enabled, is_active)
         VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [acc.name, acc.email, acc.is_enabled, acc.is_active]
      );
    }
    console.log(`• Inserted ${SAMPLE_HIDDEN_ACCESS.length} sample hidden-access rows (table was empty).`);
  } else {
    console.log('• hidden_answer_access not empty — skipping samples.');
  }
}

async function main() {
  console.log('Seeding database…');
  await db.withTransaction(async (client) => {
    await seedExamConfig(client);
    await seedQuestions(client);
    await seedSamples(client);
  });
  console.log('Seed complete.');
  await db.pool.end();
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
