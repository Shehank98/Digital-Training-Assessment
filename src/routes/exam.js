'use strict';

const express = require('express');
const config = require('../config');
const db = require('../db');
const { asyncHandler, HttpError } = require('../middleware/error');
const { signExamToken, requireExam, cookieOptions } = require('../middleware/auth');
const { isValidEmail, normalizeEmail } = require('../services/validation');
const hidden = require('../services/hidden');

const router = express.Router();

// ── Helpers ──────────────────────────────────────────────────────────────────

async function getActiveExamConfig() {
  const { rows } = await db.query(
    `SELECT * FROM exam_config WHERE is_active = TRUE ORDER BY id LIMIT 1`
  );
  if (rows.length === 0) throw new HttpError(503, 'No active assessment is configured.');
  return rows[0];
}

async function getActiveQuestions() {
  const { rows } = await db.query(
    `SELECT id, question_number, question_text
       FROM questions WHERE is_active = TRUE
      ORDER BY question_number ASC`
  );
  return rows;
}

async function getOptionsForQuestions(questionIds) {
  if (questionIds.length === 0) return new Map();
  const { rows } = await db.query(
    `SELECT id, question_id, option_label, option_text, sort_order
       FROM question_options
      WHERE question_id = ANY($1::int[])
      ORDER BY question_id, sort_order, option_label`,
    [questionIds]
  );
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.question_id)) map.set(r.question_id, []);
    map.get(r.question_id).push(r);
  }
  return map;
}

async function loadAssessment(id) {
  const { rows } = await db.query(`SELECT * FROM assessments WHERE id = $1`, [id]);
  return rows[0] || null;
}

function remainingSeconds(assessment) {
  const ms = new Date(assessment.deadline).getTime() - Date.now();
  return Math.max(0, Math.floor(ms / 1000));
}

/**
 * Finalize an assessment: snapshot correct answers, compute the score, and mark
 * it submitted. Idempotent — if already submitted, returns without changes.
 * The correct answer is snapshotted at this moment so later edits to the
 * question bank never alter historical results.
 */
async function finalizeAssessment(assessmentId, submissionType) {
  return db.withTransaction(async (client) => {
    const { rows: aRows } = await client.query(
      `SELECT * FROM assessments WHERE id = $1 FOR UPDATE`,
      [assessmentId]
    );
    const assessment = aRows[0];
    if (!assessment) throw new HttpError(404, 'Assessment not found.');
    if (assessment.status !== 'in_progress') return assessment; // already finalized

    // Load the questions that belong to this assessment (rows already created
    // at start), plus their correct option and any saved selection.
    const { rows: answerRows } = await client.query(
      `SELECT aa.id, aa.question_id, aa.selected_option_id, aa.selected_option_label,
              aa.selected_option_text
         FROM assessment_answers aa
        WHERE aa.assessment_id = $1`,
      [assessmentId]
    );

    let correctCount = 0;
    let incorrectCount = 0;
    let unansweredCount = 0;

    for (const ans of answerRows) {
      // Fetch the current correct option for this question (snapshot now).
      let correctLabel = null;
      let correctText = null;
      if (ans.question_id) {
        const { rows: cRows } = await client.query(
          `SELECT option_label, option_text FROM question_options
            WHERE question_id = $1 AND is_correct = TRUE LIMIT 1`,
          [ans.question_id]
        );
        if (cRows[0]) {
          correctLabel = cRows[0].option_label;
          correctText = cRows[0].option_text;
        }
      }

      const isAnswered = ans.selected_option_id != null;
      const isCorrect = isAnswered && ans.selected_option_label === correctLabel;

      if (!isAnswered) unansweredCount += 1;
      else if (isCorrect) correctCount += 1;
      else incorrectCount += 1;

      await client.query(
        `UPDATE assessment_answers
            SET correct_option_label = $1,
                correct_option_text  = $2,
                is_answered          = $3,
                is_correct           = $4
          WHERE id = $5`,
        [correctLabel, correctText, isAnswered, isCorrect, ans.id]
      );
    }

    const total = answerRows.length;
    const percentage = total > 0 ? Number(((correctCount / total) * 100).toFixed(2)) : 0;

    const { rows: cfgRows } = await client.query(
      `SELECT passing_score_percent FROM exam_config WHERE is_active = TRUE ORDER BY id LIMIT 1`
    );
    const passMark = cfgRows[0]?.passing_score_percent ?? 0;
    const passed = percentage >= passMark;

    const { rows: updated } = await client.query(
      `UPDATE assessments
          SET status = 'submitted',
              submitted_at = now(),
              submission_type = $1,
              total_questions = $2,
              score = $3,
              percentage = $4,
              correct_count = $5,
              incorrect_count = $6,
              unanswered_count = $7,
              passed = $8
        WHERE id = $9
        RETURNING *`,
      [submissionType, total, correctCount, percentage, correctCount,
        incorrectCount, unansweredCount, passed, assessmentId]
    );
    return updated[0];
  });
}

// ── Routes ───────────────────────────────────────────────────────────────────

/**
 * POST /api/exam/check
 * Body: { email }
 * Validates the guest against the approved list WITHOUT starting the exam.
 * Returns participant name + exam meta for the instructions screen.
 * Never reveals hidden-answer access status.
 */
router.post(
  '/check',
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    const { rows } = await db.query(
      `SELECT id, name, is_active, can_take_assessment
         FROM guests WHERE lower(email) = $1`,
      [email]
    );
    const guest = rows[0];
    if (!guest || !guest.is_active || !guest.can_take_assessment) {
      return res.status(403).json({
        error: 'This email is not approved for the assessment. Please contact the administrator.',
      });
    }
    const cfg = await getActiveExamConfig();
    const questions = await getActiveQuestions();
    return res.json({
      ok: true,
      name: guest.name,
      exam: {
        title: cfg.title,
        instruction: cfg.instruction,
        timeLimitSeconds: cfg.time_limit_seconds,
        numQuestions: questions.length,
        passingScorePercent: cfg.passing_score_percent,
      },
    });
  })
);

/**
 * POST /api/exam/start
 * Body: { email }
 * Validates the guest, then creates (or resumes) an in-progress assessment and
 * issues an exam session cookie. The timer/deadline is fixed server-side here.
 */
router.post(
  '/start',
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    const { rows: guestRows } = await db.query(
      `SELECT id, name, is_active, can_take_assessment
         FROM guests WHERE lower(email) = $1`,
      [email]
    );
    const guest = guestRows[0];
    if (!guest || !guest.is_active || !guest.can_take_assessment) {
      return res.status(403).json({
        error: 'This email is not approved for the assessment. Please contact the administrator.',
      });
    }

    // Resume an existing in-progress assessment if present and not expired.
    const { rows: existingRows } = await db.query(
      `SELECT * FROM assessments
        WHERE guest_id = $1 AND status = 'in_progress'
        ORDER BY created_at DESC LIMIT 1`,
      [guest.id]
    );
    let assessment = existingRows[0];

    if (assessment) {
      if (remainingSeconds(assessment) <= 0) {
        // Expired but never submitted — auto-submit and start a fresh one below.
        await finalizeAssessment(assessment.id, 'auto_timeout');
        assessment = null;
      }
    }

    // A submitted assessment blocks re-taking (single attempt per guest).
    if (!assessment) {
      const { rows: submittedRows } = await db.query(
        `SELECT id FROM assessments
          WHERE guest_id = $1 AND status IN ('submitted','expired') LIMIT 1`,
        [guest.id]
      );
      if (submittedRows.length > 0) {
        return res.status(409).json({
          error: 'You have already completed this assessment.',
          alreadyCompleted: true,
        });
      }
    }

    const cfg = await getActiveExamConfig();
    const questions = await getActiveQuestions();
    if (questions.length === 0) throw new HttpError(503, 'No questions are configured.');

    if (!assessment) {
      const hiddenAccess = await hidden.isEmailAuthorized(email);

      assessment = await db.withTransaction(async (client) => {
        const { rows: created } = await client.query(
          `INSERT INTO assessments
             (guest_id, participant_name, participant_email, time_allowed_seconds,
              deadline, total_questions, hidden_access)
           VALUES ($1,$2,$3,$4::int, now() + ($4::int * interval '1 second'), $5, $6)
           RETURNING *`,
          [guest.id, guest.name, email, cfg.time_limit_seconds, questions.length, hiddenAccess]
        );
        const a = created[0];

        // Pre-create one answer row per active question (snapshotting text).
        for (const q of questions) {
          await client.query(
            `INSERT INTO assessment_answers
               (assessment_id, question_id, question_number, question_text_snapshot)
             VALUES ($1,$2,$3,$4)`,
            [a.id, q.id, q.question_number, q.question_text]
          );
        }
        return a;
      });
    }

    const token = signExamToken(assessment.id);
    res.cookie(config.examCookie, token, cookieOptions(6 * 60 * 60 * 1000));
    return res.json({ ok: true });
  })
);

/**
 * GET /api/exam/state
 * Returns the full exam payload: meta, remaining time (server-computed),
 * questions with options (NO correct answers), and the participant's saved
 * selections. If the deadline has passed, the assessment is auto-submitted.
 */
router.get(
  '/state',
  requireExam,
  asyncHandler(async (req, res) => {
    let assessment = await loadAssessment(req.exam.assessmentId);
    if (!assessment) return res.status(404).json({ error: 'Assessment not found.' });

    if (assessment.status === 'in_progress' && remainingSeconds(assessment) <= 0) {
      assessment = await finalizeAssessment(assessment.id, 'auto_timeout');
    }

    if (assessment.status !== 'in_progress') {
      return res.json({ status: assessment.status, submitted: true });
    }

    const questions = await getActiveQuestions();
    const qIds = questions.map((q) => q.id);
    const optionsMap = await getOptionsForQuestions(qIds);

    // Saved selections
    const { rows: savedRows } = await db.query(
      `SELECT question_id, selected_option_id FROM assessment_answers
        WHERE assessment_id = $1`,
      [assessment.id]
    );
    const savedMap = new Map(savedRows.map((r) => [r.question_id, r.selected_option_id]));

    // Hidden coded answers — ONLY for authorized participants. Enforced here on
    // the backend; unauthorized participants never receive this field at all.
    let codesMap = new Map();
    if (assessment.hidden_access) {
      codesMap = await hidden.getCodesForQuestions(qIds);
    }

    const payload = questions.map((q) => {
      const opts = (optionsMap.get(q.id) || []).map((o) => ({
        id: o.id,
        label: o.option_label,
        text: o.option_text,
      }));
      const item = {
        id: q.id,
        number: q.question_number,
        text: q.question_text,
        options: opts,
        selectedOptionId: savedMap.get(q.id) ?? null,
      };
      // The reference tag is presented as an innocuous internal code; only
      // authorized sessions ever receive it.
      if (assessment.hidden_access && codesMap.has(q.id)) {
        item.ref = codesMap.get(q.id);
      }
      return item;
    });

    return res.json({
      status: 'in_progress',
      submitted: false,
      participantName: assessment.participant_name,
      title: (await getActiveExamConfig()).title,
      remainingSeconds: remainingSeconds(assessment),
      totalQuestions: questions.length,
      questions: payload,
    });
  })
);

/**
 * POST /api/exam/answer
 * Body: { questionId, optionId }  (optionId null clears the selection)
 * Saves a single answer. Rejected once the exam is submitted or expired.
 */
router.post(
  '/answer',
  requireExam,
  asyncHandler(async (req, res) => {
    let assessment = await loadAssessment(req.exam.assessmentId);
    if (!assessment) return res.status(404).json({ error: 'Assessment not found.' });

    if (assessment.status === 'in_progress' && remainingSeconds(assessment) <= 0) {
      assessment = await finalizeAssessment(assessment.id, 'auto_timeout');
    }
    if (assessment.status !== 'in_progress') {
      return res.status(409).json({ error: 'Assessment already submitted.', submitted: true });
    }

    const questionId = parseInt(req.body?.questionId, 10);
    const rawOption = req.body?.optionId;
    if (!Number.isInteger(questionId)) {
      return res.status(400).json({ error: 'Invalid question.' });
    }

    // Validate the answer row belongs to this assessment.
    const { rows: aaRows } = await db.query(
      `SELECT id FROM assessment_answers WHERE assessment_id = $1 AND question_id = $2`,
      [assessment.id, questionId]
    );
    if (aaRows.length === 0) {
      return res.status(400).json({ error: 'Question is not part of this assessment.' });
    }

    let optionId = null;
    let optionLabel = null;
    let optionText = null;
    if (rawOption !== null && rawOption !== undefined && rawOption !== '') {
      optionId = parseInt(rawOption, 10);
      if (!Number.isInteger(optionId)) {
        return res.status(400).json({ error: 'Invalid option.' });
      }
      // Ensure the option belongs to the question.
      const { rows: optRows } = await db.query(
        `SELECT id, option_label, option_text FROM question_options
          WHERE id = $1 AND question_id = $2`,
        [optionId, questionId]
      );
      if (optRows.length === 0) {
        return res.status(400).json({ error: 'Option does not belong to this question.' });
      }
      optionLabel = optRows[0].option_label;
      optionText = optRows[0].option_text;
    }

    await db.query(
      `UPDATE assessment_answers
          SET selected_option_id = $1,
              selected_option_label = $2,
              selected_option_text = $3,
              is_answered = $4
        WHERE assessment_id = $5 AND question_id = $6`,
      [optionId, optionLabel, optionText, optionId != null, assessment.id, questionId]
    );

    const { rows: countRows } = await db.query(
      `SELECT COUNT(*)::int AS answered FROM assessment_answers
        WHERE assessment_id = $1 AND is_answered = TRUE`,
      [assessment.id]
    );

    return res.json({ ok: true, answeredCount: countRows[0].answered });
  })
);

/**
 * POST /api/exam/submit
 * Finalizes the assessment and returns the result.
 */
router.post(
  '/submit',
  requireExam,
  asyncHandler(async (req, res) => {
    const assessment = await loadAssessment(req.exam.assessmentId);
    if (!assessment) return res.status(404).json({ error: 'Assessment not found.' });

    const expired = assessment.status === 'in_progress' && remainingSeconds(assessment) <= 0;
    const finalized = await finalizeAssessment(
      assessment.id,
      expired ? 'auto_timeout' : 'manual'
    );

    return res.json({ ok: true, result: buildResultSummary(finalized) });
  })
);

/** GET /api/exam/result — result summary for a finished assessment. */
router.get(
  '/result',
  requireExam,
  asyncHandler(async (req, res) => {
    const assessment = await loadAssessment(req.exam.assessmentId);
    if (!assessment) return res.status(404).json({ error: 'Assessment not found.' });
    if (assessment.status === 'in_progress') {
      return res.status(409).json({ error: 'Assessment is still in progress.' });
    }
    return res.json({ ok: true, result: buildResultSummary(assessment) });
  })
);

/**
 * GET /api/exam/review
 * Per-question breakdown for a finished assessment: the participant's answer,
 * the correct answer (snapshotted at submission), each option, and the status.
 * Only available to the participant's own submitted assessment. The hidden
 * reference codes are never included here.
 */
router.get(
  '/review',
  requireExam,
  asyncHandler(async (req, res) => {
    const assessment = await loadAssessment(req.exam.assessmentId);
    if (!assessment) return res.status(404).json({ error: 'Assessment not found.' });
    if (assessment.status === 'in_progress') {
      return res.status(409).json({ error: 'Assessment is still in progress.' });
    }

    const { rows: answers } = await db.query(
      `SELECT question_id, question_number, question_text_snapshot,
              selected_option_label, selected_option_text,
              correct_option_label, correct_option_text,
              is_answered, is_correct
         FROM assessment_answers
        WHERE assessment_id = $1
        ORDER BY question_number ASC`,
      [assessment.id]
    );

    const questionIds = answers.map((a) => a.question_id).filter((id) => id != null);
    const optionsMap = await getOptionsForQuestions(questionIds);

    const questions = answers.map((a) => ({
      number: a.question_number,
      text: a.question_text_snapshot,
      options: (optionsMap.get(a.question_id) || []).map((o) => ({
        label: o.option_label,
        text: o.option_text,
      })),
      selectedLabel: a.selected_option_label,
      selectedText: a.selected_option_text,
      correctLabel: a.correct_option_label,
      correctText: a.correct_option_text,
      isAnswered: a.is_answered,
      isCorrect: a.is_correct,
    }));

    return res.json({ ok: true, result: buildResultSummary(assessment), questions });
  })
);

function buildResultSummary(a) {
  return {
    title: undefined,
    score: a.score,
    totalQuestions: a.total_questions,
    percentage: Number(a.percentage),
    correct: a.correct_count,
    incorrect: a.incorrect_count,
    unanswered: a.unanswered_count,
    passed: a.passed,
    submittedAt: a.submitted_at,
    submissionType: a.submission_type,
  };
}

module.exports = router;
