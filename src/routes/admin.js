'use strict';

const express = require('express');
const db = require('../db');
const { asyncHandler, HttpError } = require('../middleware/error');
const { requireAdmin, ROLES } = require('../middleware/auth');
const audit = require('../services/audit');
const hidden = require('../services/hidden');
const { isValidEmail, normalizeEmail, cleanString } = require('../services/validation');

const router = express.Router();

// Every route here requires at least NORMAL_ADMIN. A HIDDEN_ADMIN token also
// satisfies this (superset), so the hidden panel reuses these endpoints.
// IMPORTANT: none of these endpoints ever read or return hidden-answer data.
router.use(requireAdmin(ROLES.NORMAL_ADMIN));

// ── Dashboard ────────────────────────────────────────────────────────────────
router.get(
  '/dashboard',
  asyncHandler(async (req, res) => {
    const [{ rows: q }, { rows: g }, { rows: a }, { rows: avg }, { rows: recent }] =
      await Promise.all([
        db.query(`SELECT COUNT(*)::int AS c FROM questions WHERE is_active = TRUE`),
        db.query(`SELECT COUNT(*)::int AS c FROM guests`),
        db.query(`SELECT COUNT(*)::int AS c FROM assessments WHERE status = 'submitted'`),
        db.query(`SELECT COALESCE(ROUND(AVG(percentage),2),0) AS avg FROM assessments WHERE status = 'submitted'`),
        db.query(
          `SELECT id, participant_name, participant_email, score, total_questions,
                  percentage, status, submitted_at, created_at
             FROM assessments ORDER BY created_at DESC LIMIT 10`
        ),
      ]);
    res.json({
      totalQuestions: q[0].c,
      totalParticipants: g[0].c,
      completedAssessments: a[0].c,
      averageScore: Number(avg[0].avg),
      recentResults: recent,
    });
  })
);

// ── Exam configuration ───────────────────────────────────────────────────────
router.get(
  '/config',
  asyncHandler(async (req, res) => {
    const { rows } = await db.query(`SELECT * FROM exam_config ORDER BY id LIMIT 1`);
    res.json(rows[0] || null);
  })
);

router.put(
  '/config',
  asyncHandler(async (req, res) => {
    const { rows: current } = await db.query(`SELECT * FROM exam_config ORDER BY id LIMIT 1`);
    if (current.length === 0) throw new HttpError(404, 'No exam configuration found.');
    const cfg = current[0];

    const title = cleanString(req.body.title, 200) ?? cfg.title;
    const instruction = cleanString(req.body.instruction, 500) ?? cfg.instruction;
    const timeLimit = Number.isInteger(req.body.time_limit_seconds)
      ? req.body.time_limit_seconds : cfg.time_limit_seconds;
    const passing = Number.isInteger(req.body.passing_score_percent)
      ? req.body.passing_score_percent : cfg.passing_score_percent;
    const isActive = typeof req.body.is_active === 'boolean' ? req.body.is_active : cfg.is_active;

    if (timeLimit <= 0) throw new HttpError(400, 'Time limit must be positive.');
    if (passing < 0 || passing > 100) throw new HttpError(400, 'Passing score must be 0–100.');

    const { rows } = await db.query(
      `UPDATE exam_config
          SET title = $1, instruction = $2, time_limit_seconds = $3,
              passing_score_percent = $4, is_active = $5
        WHERE id = $6 RETURNING *`,
      [title, instruction, timeLimit, passing, isActive, cfg.id]
    );
    await audit.log({
      entityType: 'exam_config', entityId: cfg.id, entityLabel: 'Exam configuration',
      action: 'update', adminRole: req.admin.role,
      description: 'Exam configuration updated',
    });
    res.json(rows[0]);
  })
);

// ── Questions ────────────────────────────────────────────────────────────────
// Returns questions + options + which option is correct. NO hidden data.
router.get(
  '/questions',
  asyncHandler(async (req, res) => {
    const { rows: questions } = await db.query(
      `SELECT id, question_number, question_text, is_active, updated_at
         FROM questions ORDER BY question_number ASC`
    );
    const ids = questions.map((q) => q.id);
    let optionsMap = new Map();
    if (ids.length > 0) {
      const { rows: opts } = await db.query(
        `SELECT id, question_id, option_label, option_text, is_correct, sort_order
           FROM question_options WHERE question_id = ANY($1::int[])
          ORDER BY question_id, sort_order, option_label`,
        [ids]
      );
      for (const o of opts) {
        if (!optionsMap.has(o.question_id)) optionsMap.set(o.question_id, []);
        optionsMap.get(o.question_id).push(o);
      }
    }
    res.json(
      questions.map((q) => ({
        ...q,
        options: (optionsMap.get(q.id) || []).map((o) => ({
          id: o.id,
          label: o.option_label,
          text: o.option_text,
          isCorrect: o.is_correct,
          sortOrder: o.sort_order,
        })),
      }))
    );
  })
);

// Create a question with its options.
router.post(
  '/questions',
  asyncHandler(async (req, res) => {
    const text = cleanString(req.body.question_text, 5000);
    const number = parseInt(req.body.question_number, 10);
    const options = Array.isArray(req.body.options) ? req.body.options : [];
    if (!text) throw new HttpError(400, 'Question text is required.');
    if (!Number.isInteger(number) || number < 1) throw new HttpError(400, 'Valid question number required.');
    if (options.length < 2) throw new HttpError(400, 'At least two options are required.');

    const cleanOpts = options.map((o, i) => ({
      label: cleanString(o.label, 8) || String.fromCharCode(65 + i),
      text: cleanString(o.text, 2000),
      isCorrect: o.isCorrect === true,
      sortOrder: i,
    }));
    if (cleanOpts.some((o) => !o.text)) throw new HttpError(400, 'All options need text.');
    if (cleanOpts.filter((o) => o.isCorrect).length !== 1) {
      throw new HttpError(400, 'Exactly one option must be marked correct.');
    }

    const created = await db.withTransaction(async (client) => {
      const { rows: qRows } = await client.query(
        `INSERT INTO questions (question_number, question_text) VALUES ($1,$2) RETURNING *`,
        [number, text]
      );
      const q = qRows[0];
      for (const o of cleanOpts) {
        await client.query(
          `INSERT INTO question_options (question_id, option_label, option_text, is_correct, sort_order)
           VALUES ($1,$2,$3,$4,$5)`,
          [q.id, o.label, o.text, o.isCorrect, o.sortOrder]
        );
      }
      await audit.log({
        entityType: 'question', entityId: q.id, entityLabel: `Question ${number}`,
        action: 'create', adminRole: req.admin.role,
        description: `Created question ${number}`,
      }, client);
      return q;
    }).catch((err) => {
      if (err.code === '23505') throw new HttpError(409, 'A question with that number already exists.');
      throw err;
    });

    res.status(201).json(created);
  })
);

// Update question text / active flag.
router.put(
  '/questions/:id',
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { rows: cur } = await db.query(`SELECT * FROM questions WHERE id = $1`, [id]);
    if (cur.length === 0) throw new HttpError(404, 'Question not found.');
    const q = cur[0];

    const newText = cleanString(req.body.question_text, 5000) ?? q.question_text;
    const isActive = typeof req.body.is_active === 'boolean' ? req.body.is_active : q.is_active;

    const { rows } = await db.query(
      `UPDATE questions SET question_text = $1, is_active = $2 WHERE id = $3 RETURNING *`,
      [newText, isActive, id]
    );

    if (newText !== q.question_text) {
      await audit.log({
        entityType: 'question', entityId: id, entityLabel: `Question ${q.question_number}`,
        action: 'update', fieldChanged: 'question_text',
        oldValue: q.question_text, newValue: newText, adminRole: req.admin.role,
        description: `Edited text of question ${q.question_number}`,
      });
    }
    if (isActive !== q.is_active) {
      await audit.log({
        entityType: 'question', entityId: id, entityLabel: `Question ${q.question_number}`,
        action: 'update', fieldChanged: 'is_active',
        oldValue: String(q.is_active), newValue: String(isActive), adminRole: req.admin.role,
        description: `Set question ${q.question_number} ${isActive ? 'active' : 'inactive'}`,
      });
    }
    res.json(rows[0]);
  })
);

// Update a single option's text.
router.put(
  '/options/:optId',
  asyncHandler(async (req, res) => {
    const optId = parseInt(req.params.optId, 10);
    const { rows: cur } = await db.query(
      `SELECT o.*, q.question_number FROM question_options o
         JOIN questions q ON q.id = o.question_id WHERE o.id = $1`,
      [optId]
    );
    if (cur.length === 0) throw new HttpError(404, 'Option not found.');
    const opt = cur[0];

    const newText = cleanString(req.body.option_text, 2000);
    if (!newText) throw new HttpError(400, 'Option text is required.');

    const { rows } = await db.query(
      `UPDATE question_options SET option_text = $1 WHERE id = $2 RETURNING *`,
      [newText, optId]
    );
    if (newText !== opt.option_text) {
      await audit.log({
        entityType: 'question_option', entityId: optId,
        entityLabel: `Question ${opt.question_number} option ${opt.option_label}`,
        action: 'update', fieldChanged: 'option_text',
        oldValue: opt.option_text, newValue: newText, adminRole: req.admin.role,
        description: `Edited option ${opt.option_label} of question ${opt.question_number}`,
      });
    }
    res.json(rows[0]);
  })
);

// Change which option is correct for a question.
router.put(
  '/questions/:id/correct',
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const optionId = parseInt(req.body.optionId, 10);
    if (!Number.isInteger(optionId)) throw new HttpError(400, 'optionId is required.');

    const { rows: qRows } = await db.query(`SELECT * FROM questions WHERE id = $1`, [id]);
    if (qRows.length === 0) throw new HttpError(404, 'Question not found.');
    const q = qRows[0];

    const { rows: optRows } = await db.query(
      `SELECT * FROM question_options WHERE question_id = $1 ORDER BY sort_order, option_label`,
      [id]
    );
    const target = optRows.find((o) => o.id === optionId);
    if (!target) throw new HttpError(400, 'Option does not belong to this question.');
    const previous = optRows.find((o) => o.is_correct);

    await db.withTransaction(async (client) => {
      // Clear then set to satisfy the single-correct constraint safely.
      await client.query(
        `UPDATE question_options SET is_correct = FALSE WHERE question_id = $1`, [id]
      );
      await client.query(
        `UPDATE question_options SET is_correct = TRUE WHERE id = $1`, [optionId]
      );
      await audit.log({
        entityType: 'question', entityId: id, entityLabel: `Question ${q.question_number}`,
        action: 'update', fieldChanged: 'correct_answer',
        oldValue: previous ? previous.option_label : null,
        newValue: target.option_label, adminRole: req.admin.role,
        description: `Correct answer changed from ${previous ? previous.option_label : '—'} → ${target.option_label}`,
      }, client);

      // Keep the hidden coded answer in sync: its first character must always
      // encode the correct option. This happens server-side only — the normal
      // admin never sees the code, and the change is recorded as a
      // hidden-related audit entry visible only to the hidden admin.
      const codeChange = await hidden.syncCodeToCorrectLabel(client, id, target.option_label);
      if (codeChange) {
        await audit.log({
          entityType: 'hidden_code', entityId: id, entityLabel: `Question ${q.question_number}`,
          action: 'update', fieldChanged: 'hidden_code',
          oldValue: codeChange.oldCode, newValue: codeChange.newCode,
          adminRole: req.admin.role, isHiddenRelated: true,
          description: `Hidden code auto-updated to ${codeChange.newCode} after correct answer changed to ${target.option_label}`,
        }, client);
      }
    });

    res.json({ ok: true });
  })
);

// ── Guests (participant management) ──────────────────────────────────────────
router.get(
  '/guests',
  asyncHandler(async (req, res) => {
    const search = cleanString(req.query.search, 200);
    let sql = `SELECT id, name, email, identifier, is_active, can_take_assessment, created_at
                 FROM guests`;
    const params = [];
    if (search) {
      params.push(`%${search.toLowerCase()}%`);
      sql += ` WHERE lower(name) LIKE $1 OR lower(email) LIKE $1`;
    }
    sql += ` ORDER BY name ASC`;
    const { rows } = await db.query(sql, params);
    res.json(rows);
  })
);

router.post(
  '/guests',
  asyncHandler(async (req, res) => {
    const name = cleanString(req.body.name, 200);
    const email = normalizeEmail(req.body.email);
    const identifier = cleanString(req.body.identifier, 100);
    const isActive = typeof req.body.is_active === 'boolean' ? req.body.is_active : true;
    const canTake = typeof req.body.can_take_assessment === 'boolean' ? req.body.can_take_assessment : true;
    if (!name) throw new HttpError(400, 'Name is required.');
    if (!isValidEmail(email)) throw new HttpError(400, 'A valid email is required.');

    const created = await db.query(
      `INSERT INTO guests (name, email, identifier, is_active, can_take_assessment)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [name, email, identifier, isActive, canTake]
    ).catch((err) => {
      if (err.code === '23505') throw new HttpError(409, 'A guest with that email already exists.');
      throw err;
    });
    await audit.log({
      entityType: 'guest', entityId: created.rows[0].id, entityLabel: name,
      action: 'create', adminRole: req.admin.role, description: `Added guest ${name} (${email})`,
    });
    res.status(201).json(created.rows[0]);
  })
);

router.put(
  '/guests/:id',
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { rows: cur } = await db.query(`SELECT * FROM guests WHERE id = $1`, [id]);
    if (cur.length === 0) throw new HttpError(404, 'Guest not found.');
    const g = cur[0];

    const name = cleanString(req.body.name, 200) ?? g.name;
    const email = req.body.email !== undefined ? normalizeEmail(req.body.email) : g.email;
    const identifier = req.body.identifier !== undefined
      ? cleanString(req.body.identifier, 100) : g.identifier;
    const isActive = typeof req.body.is_active === 'boolean' ? req.body.is_active : g.is_active;
    const canTake = typeof req.body.can_take_assessment === 'boolean'
      ? req.body.can_take_assessment : g.can_take_assessment;
    if (!isValidEmail(email)) throw new HttpError(400, 'A valid email is required.');

    const { rows } = await db.query(
      `UPDATE guests SET name=$1, email=$2, identifier=$3, is_active=$4, can_take_assessment=$5
        WHERE id=$6 RETURNING *`,
      [name, email, identifier, isActive, canTake, id]
    ).catch((err) => {
      if (err.code === '23505') throw new HttpError(409, 'A guest with that email already exists.');
      throw err;
    });
    await audit.log({
      entityType: 'guest', entityId: id, entityLabel: name,
      action: 'update', adminRole: req.admin.role, description: `Updated guest ${name}`,
    });
    res.json(rows[0]);
  })
);

router.delete(
  '/guests/:id',
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { rows: cur } = await db.query(`SELECT * FROM guests WHERE id = $1`, [id]);
    if (cur.length === 0) throw new HttpError(404, 'Guest not found.');
    await db.query(`DELETE FROM guests WHERE id = $1`, [id]);
    await audit.log({
      entityType: 'guest', entityId: id, entityLabel: cur[0].name,
      action: 'delete', adminRole: req.admin.role, description: `Removed guest ${cur[0].name}`,
    });
    res.json({ ok: true });
  })
);

// ── Results ──────────────────────────────────────────────────────────────────
router.get(
  '/results',
  asyncHandler(async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, participant_name, participant_email, status, score, total_questions,
              percentage, correct_count, incorrect_count, unanswered_count, passed,
              start_time, submitted_at, submission_type, time_allowed_seconds, created_at
         FROM assessments ORDER BY created_at DESC LIMIT 500`
    );
    res.json(rows.map(withTimeTaken));
  })
);

router.get(
  '/results/:id',
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { rows: aRows } = await db.query(`SELECT * FROM assessments WHERE id = $1`, [id]);
    if (aRows.length === 0) throw new HttpError(404, 'Result not found.');
    const { rows: answers } = await db.query(
      `SELECT question_number, question_text_snapshot, selected_option_label,
              selected_option_text, correct_option_label, correct_option_text,
              is_answered, is_correct
         FROM assessment_answers WHERE assessment_id = $1 ORDER BY question_number ASC`,
      [id]
    );
    res.json({ assessment: withTimeTaken(aRows[0]), answers });
  })
);

// Delete a single assessment result (answers cascade). Lets that guest retake.
router.delete(
  '/results/:id',
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { rows } = await db.query(
      `SELECT id, participant_name, participant_email FROM assessments WHERE id = $1`,
      [id]
    );
    if (rows.length === 0) throw new HttpError(404, 'Result not found.');
    await db.query(`DELETE FROM assessments WHERE id = $1`, [id]);
    await audit.log({
      entityType: 'assessment', entityId: id, entityLabel: rows[0].participant_name,
      action: 'delete', adminRole: req.admin.role,
      description: `Deleted assessment result for ${rows[0].participant_name} (${rows[0].participant_email})`,
    });
    res.json({ ok: true });
  })
);

// Reset ALL assessment results (answers cascade). Everyone can retake.
router.post(
  '/results/reset',
  asyncHandler(async (req, res) => {
    const { rows } = await db.query(`SELECT COUNT(*)::int AS c FROM assessments`);
    const count = rows[0].c;
    await db.query(`DELETE FROM assessments`);
    await audit.log({
      entityType: 'assessment', action: 'delete', adminRole: req.admin.role,
      description: `Reset all assessment results (${count} deleted)`,
    });
    res.json({ ok: true, deleted: count });
  })
);

// ── Audit history (NORMAL: hidden-related entries are excluded) ──────────────
router.get(
  '/audit',
  asyncHandler(async (req, res) => {
    const rows = await audit.list({ includeHidden: false, limit: 300 });
    res.json(rows);
  })
);

function withTimeTaken(a) {
  let timeTakenSeconds = null;
  if (a.submitted_at && a.start_time) {
    timeTakenSeconds = Math.max(
      0,
      Math.floor((new Date(a.submitted_at).getTime() - new Date(a.start_time).getTime()) / 1000)
    );
  }
  return { ...a, percentage: Number(a.percentage), timeTakenSeconds };
}

module.exports = router;
