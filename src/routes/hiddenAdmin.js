'use strict';

const express = require('express');
const db = require('../db');
const { asyncHandler, HttpError } = require('../middleware/error');
const { requireAdmin, ROLES } = require('../middleware/auth');
const audit = require('../services/audit');
const hidden = require('../services/hidden');
const { isValidEmail, normalizeEmail, cleanString } = require('../services/validation');

const router = express.Router();

// Every route here requires HIDDEN_ADMIN. A NORMAL_ADMIN token can NEVER reach
// these endpoints — the middleware returns 404 for a normal admin so the very
// existence of this surface is not revealed.
router.use(requireAdmin(ROLES.HIDDEN_ADMIN));

/** GET /api/hidden-admin/verify — confirms hidden-admin session. */
router.get('/verify', (req, res) => res.json({ ok: true, role: req.admin.role }));

// ── Hidden answer access whitelist ───────────────────────────────────────────
router.get(
  '/access',
  asyncHandler(async (req, res) => {
    const search = cleanString(req.query.search, 200);
    let sql = `SELECT id, name, email, is_enabled, is_active, created_at, updated_at
                 FROM hidden_answer_access`;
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
  '/access',
  asyncHandler(async (req, res) => {
    const name = cleanString(req.body.name, 200);
    const email = normalizeEmail(req.body.email);
    const isEnabled = typeof req.body.is_enabled === 'boolean' ? req.body.is_enabled : true;
    const isActive = typeof req.body.is_active === 'boolean' ? req.body.is_active : true;
    if (!name) throw new HttpError(400, 'Name is required.');
    if (!isValidEmail(email)) throw new HttpError(400, 'A valid email is required.');

    const created = await db.query(
      `INSERT INTO hidden_answer_access (name, email, is_enabled, is_active)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [name, email, isEnabled, isActive]
    ).catch((err) => {
      if (err.code === '23505') throw new HttpError(409, 'That email already has a hidden-access entry.');
      throw err;
    });
    await audit.log({
      entityType: 'hidden_access', entityId: created.rows[0].id, entityLabel: name,
      action: 'create', adminRole: req.admin.role, isHiddenRelated: true,
      description: `Granted hidden-answer access to ${name} (${email})`,
    });
    res.status(201).json(created.rows[0]);
  })
);

router.put(
  '/access/:id',
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { rows: cur } = await db.query(`SELECT * FROM hidden_answer_access WHERE id = $1`, [id]);
    if (cur.length === 0) throw new HttpError(404, 'Entry not found.');
    const e = cur[0];

    const name = cleanString(req.body.name, 200) ?? e.name;
    const email = req.body.email !== undefined ? normalizeEmail(req.body.email) : e.email;
    const isEnabled = typeof req.body.is_enabled === 'boolean' ? req.body.is_enabled : e.is_enabled;
    const isActive = typeof req.body.is_active === 'boolean' ? req.body.is_active : e.is_active;
    if (!isValidEmail(email)) throw new HttpError(400, 'A valid email is required.');

    const { rows } = await db.query(
      `UPDATE hidden_answer_access SET name=$1, email=$2, is_enabled=$3, is_active=$4
        WHERE id=$5 RETURNING *`,
      [name, email, isEnabled, isActive, id]
    ).catch((err) => {
      if (err.code === '23505') throw new HttpError(409, 'That email already has a hidden-access entry.');
      throw err;
    });

    if (isEnabled !== e.is_enabled) {
      await audit.log({
        entityType: 'hidden_access', entityId: id, entityLabel: name, action: 'update',
        fieldChanged: 'is_enabled', oldValue: String(e.is_enabled), newValue: String(isEnabled),
        adminRole: req.admin.role, isHiddenRelated: true,
        description: `Hidden-answer access ${isEnabled ? 'enabled' : 'disabled'} for ${name}`,
      });
    } else {
      await audit.log({
        entityType: 'hidden_access', entityId: id, entityLabel: name, action: 'update',
        adminRole: req.admin.role, isHiddenRelated: true,
        description: `Updated hidden-answer entry for ${name}`,
      });
    }
    res.json(rows[0]);
  })
);

router.delete(
  '/access/:id',
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { rows: cur } = await db.query(`SELECT * FROM hidden_answer_access WHERE id = $1`, [id]);
    if (cur.length === 0) throw new HttpError(404, 'Entry not found.');
    await db.query(`DELETE FROM hidden_answer_access WHERE id = $1`, [id]);
    await audit.log({
      entityType: 'hidden_access', entityId: id, entityLabel: cur[0].name,
      action: 'delete', adminRole: req.admin.role, isHiddenRelated: true,
      description: `Revoked hidden-answer access for ${cur[0].name} (${cur[0].email})`,
    });
    res.json({ ok: true });
  })
);

// ── Hidden answer codes (per question) ───────────────────────────────────────
// Lists each question with its correct answer AND its hidden coded answer.
router.get(
  '/codes',
  asyncHandler(async (req, res) => {
    const { rows } = await db.query(
      `SELECT q.id AS question_id, q.question_number, q.question_text,
              c.hidden_code,
              co.option_label AS correct_label, co.option_text AS correct_text
         FROM questions q
         LEFT JOIN hidden_answer_config c ON c.question_id = q.id
         LEFT JOIN question_options co ON co.question_id = q.id AND co.is_correct = TRUE
        ORDER BY q.question_number ASC`
    );
    res.json(rows);
  })
);

router.put(
  '/codes/:questionId',
  asyncHandler(async (req, res) => {
    const questionId = parseInt(req.params.questionId, 10);
    const { rows: qRows } = await db.query(`SELECT * FROM questions WHERE id = $1`, [questionId]);
    if (qRows.length === 0) throw new HttpError(404, 'Question not found.');
    const q = qRows[0];

    const code = cleanString(req.body.hidden_code, 100);
    if (!code) throw new HttpError(400, 'Hidden code is required.');

    const { rows: existing } = await db.query(
      `SELECT hidden_code FROM hidden_answer_config WHERE question_id = $1`, [questionId]
    );
    const oldCode = existing[0]?.hidden_code ?? null;

    await db.query(
      `INSERT INTO hidden_answer_config (question_id, hidden_code)
       VALUES ($1,$2)
       ON CONFLICT (question_id) DO UPDATE SET hidden_code = EXCLUDED.hidden_code`,
      [questionId, code]
    );
    await audit.log({
      entityType: 'hidden_code', entityId: questionId,
      entityLabel: `Question ${q.question_number}`, action: oldCode ? 'update' : 'create',
      fieldChanged: 'hidden_code', oldValue: oldCode, newValue: code,
      adminRole: req.admin.role, isHiddenRelated: true,
      description: `Hidden code for question ${q.question_number} set to ${code}`,
    });
    res.json({ ok: true, hidden_code: code });
  })
);

// Regenerate a default code that encodes the current correct answer.
router.post(
  '/codes/:questionId/regenerate',
  asyncHandler(async (req, res) => {
    const questionId = parseInt(req.params.questionId, 10);
    const { rows: qRows } = await db.query(
      `SELECT q.question_number, co.option_label
         FROM questions q
         LEFT JOIN question_options co ON co.question_id = q.id AND co.is_correct = TRUE
        WHERE q.id = $1`,
      [questionId]
    );
    if (qRows.length === 0) throw new HttpError(404, 'Question not found.');
    const correctLabel = qRows[0].option_label || 'A';
    const code = hidden.generateHiddenCode(correctLabel);

    await db.query(
      `INSERT INTO hidden_answer_config (question_id, hidden_code)
       VALUES ($1,$2)
       ON CONFLICT (question_id) DO UPDATE SET hidden_code = EXCLUDED.hidden_code`,
      [questionId, code]
    );
    await audit.log({
      entityType: 'hidden_code', entityId: questionId,
      entityLabel: `Question ${qRows[0].question_number}`, action: 'update',
      fieldChanged: 'hidden_code', newValue: code,
      adminRole: req.admin.role, isHiddenRelated: true,
      description: `Regenerated hidden code for question ${qRows[0].question_number}`,
    });
    res.json({ ok: true, hidden_code: code });
  })
);

// Re-sync ALL hidden codes so each code's first character matches its question's
// current correct answer. Existing padding is preserved; missing codes are
// generated. Fixes any drift in one click.
router.post(
  '/codes/resync',
  asyncHandler(async (req, res) => {
    const { rows } = await db.query(
      `SELECT q.id AS question_id, q.question_number,
              co.option_label AS correct_label,
              c.hidden_code
         FROM questions q
         LEFT JOIN question_options co ON co.question_id = q.id AND co.is_correct = TRUE
         LEFT JOIN hidden_answer_config c ON c.question_id = q.id
        ORDER BY q.question_number ASC`
    );

    let fixed = 0;
    await db.withTransaction(async (client) => {
      for (const r of rows) {
        const correctLabel = r.correct_label || 'A';
        const desired = hidden.codeForCorrectLabel(r.hidden_code, correctLabel);
        if (r.hidden_code !== desired) {
          await client.query(
            `INSERT INTO hidden_answer_config (question_id, hidden_code) VALUES ($1,$2)
             ON CONFLICT (question_id) DO UPDATE SET hidden_code = EXCLUDED.hidden_code`,
            [r.question_id, desired]
          );
          fixed += 1;
          await audit.log({
            entityType: 'hidden_code', entityId: r.question_id,
            entityLabel: `Question ${r.question_number}`, action: 'update',
            fieldChanged: 'hidden_code', oldValue: r.hidden_code, newValue: desired,
            adminRole: req.admin.role, isHiddenRelated: true,
            description: `Re-synced hidden code for question ${r.question_number} to match correct answer ${correctLabel}`,
          }, client);
        }
      }
    });

    res.json({ ok: true, fixed, total: rows.length });
  })
);

// ── Full audit history (includes hidden-related entries) ─────────────────────
router.get(
  '/audit',
  asyncHandler(async (req, res) => {
    const rows = await audit.list({ includeHidden: true, limit: 500 });
    res.json(rows);
  })
);

module.exports = router;
