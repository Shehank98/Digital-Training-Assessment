'use strict';

/**
 * Initial schema for the Digital Training Assessment system.
 *
 * Design notes:
 *  - Hidden-answer data lives in dedicated tables (hidden_answer_access,
 *    hidden_answer_config) that normal-admin queries never touch. This keeps
 *    the hidden feature logically separated at the database level.
 *  - assessment_answers snapshots the correct answer (label + text) at the time
 *    of submission so later edits to the question bank never change historical
 *    results.
 */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.createExtension('pgcrypto', { ifNotExists: true });

  // ── Exam configuration (single active row expected, but supports many) ──────
  pgm.sql(`
    CREATE TABLE exam_config (
      id                    SERIAL PRIMARY KEY,
      title                 TEXT NOT NULL DEFAULT 'Assessment',
      instruction           TEXT NOT NULL DEFAULT 'Select ONE best answer.',
      time_limit_seconds    INTEGER NOT NULL DEFAULT 4500 CHECK (time_limit_seconds > 0),
      num_questions         INTEGER NOT NULL DEFAULT 40 CHECK (num_questions > 0),
      passing_score_percent INTEGER NOT NULL DEFAULT 70 CHECK (passing_score_percent BETWEEN 0 AND 100),
      is_active             BOOLEAN NOT NULL DEFAULT TRUE,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  // ── Questions ───────────────────────────────────────────────────────────────
  pgm.sql(`
    CREATE TABLE questions (
      id              SERIAL PRIMARY KEY,
      question_number INTEGER NOT NULL UNIQUE,
      question_text   TEXT NOT NULL,
      is_active       BOOLEAN NOT NULL DEFAULT TRUE,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX idx_questions_active ON questions (is_active);
  `);

  // ── Question options ─────────────────────────────────────────────────────────
  pgm.sql(`
    CREATE TABLE question_options (
      id           SERIAL PRIMARY KEY,
      question_id  INTEGER NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
      option_label TEXT NOT NULL,
      option_text  TEXT NOT NULL,
      is_correct   BOOLEAN NOT NULL DEFAULT FALSE,
      sort_order   INTEGER NOT NULL DEFAULT 0,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (question_id, option_label)
    );
    CREATE INDEX idx_options_question ON question_options (question_id);
    -- Guarantee at most one correct option per question.
    CREATE UNIQUE INDEX idx_one_correct_per_question
      ON question_options (question_id) WHERE is_correct;
  `);

  // ── Guests (approved participants) ───────────────────────────────────────────
  pgm.sql(`
    CREATE TABLE guests (
      id                  SERIAL PRIMARY KEY,
      name                TEXT NOT NULL,
      email               TEXT NOT NULL UNIQUE,
      identifier          TEXT,
      is_active           BOOLEAN NOT NULL DEFAULT TRUE,
      can_take_assessment BOOLEAN NOT NULL DEFAULT TRUE,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX idx_guests_email_lower ON guests (lower(email));
  `);

  // ── HIDDEN: whitelist of emails allowed to receive hidden coded answers ──────
  // Kept fully separate from `guests`. Normal admin queries never read this.
  pgm.sql(`
    CREATE TABLE hidden_answer_access (
      id         SERIAL PRIMARY KEY,
      name       TEXT NOT NULL,
      email      TEXT NOT NULL UNIQUE,
      is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      is_active  BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX idx_hidden_access_email_lower ON hidden_answer_access (lower(email));
  `);

  // ── HIDDEN: per-question coded answer configuration ──────────────────────────
  pgm.sql(`
    CREATE TABLE hidden_answer_config (
      id          SERIAL PRIMARY KEY,
      question_id INTEGER NOT NULL UNIQUE REFERENCES questions (id) ON DELETE CASCADE,
      hidden_code TEXT NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  // ── Assessments ──────────────────────────────────────────────────────────────
  pgm.sql(`
    CREATE TABLE assessments (
      id                 SERIAL PRIMARY KEY,
      guest_id           INTEGER REFERENCES guests (id) ON DELETE SET NULL,
      participant_name   TEXT NOT NULL,
      participant_email  TEXT NOT NULL,
      status             TEXT NOT NULL DEFAULT 'in_progress'
                           CHECK (status IN ('in_progress', 'submitted', 'expired')),
      time_allowed_seconds INTEGER NOT NULL,
      start_time         TIMESTAMPTZ NOT NULL DEFAULT now(),
      deadline           TIMESTAMPTZ NOT NULL,
      submitted_at       TIMESTAMPTZ,
      submission_type    TEXT CHECK (submission_type IN ('manual', 'auto_timeout')),
      total_questions    INTEGER NOT NULL DEFAULT 0,
      score              INTEGER NOT NULL DEFAULT 0,
      percentage         NUMERIC(5,2) NOT NULL DEFAULT 0,
      correct_count      INTEGER NOT NULL DEFAULT 0,
      incorrect_count    INTEGER NOT NULL DEFAULT 0,
      unanswered_count   INTEGER NOT NULL DEFAULT 0,
      passed             BOOLEAN,
      -- Snapshot of whether this participant had hidden-answer access at start.
      hidden_access      BOOLEAN NOT NULL DEFAULT FALSE,
      created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX idx_assessments_email ON assessments (lower(participant_email));
    CREATE INDEX idx_assessments_status ON assessments (status);
    CREATE INDEX idx_assessments_created ON assessments (created_at DESC);
  `);

  // ── Assessment answers (one row per question per assessment) ─────────────────
  pgm.sql(`
    CREATE TABLE assessment_answers (
      id                      SERIAL PRIMARY KEY,
      assessment_id           INTEGER NOT NULL REFERENCES assessments (id) ON DELETE CASCADE,
      question_id             INTEGER REFERENCES questions (id) ON DELETE SET NULL,
      question_number         INTEGER NOT NULL,
      question_text_snapshot  TEXT NOT NULL,
      selected_option_id      INTEGER REFERENCES question_options (id) ON DELETE SET NULL,
      selected_option_label   TEXT,
      selected_option_text    TEXT,
      correct_option_label    TEXT,
      correct_option_text     TEXT,
      is_answered             BOOLEAN NOT NULL DEFAULT FALSE,
      is_correct              BOOLEAN NOT NULL DEFAULT FALSE,
      created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (assessment_id, question_id)
    );
    CREATE INDEX idx_answers_assessment ON assessment_answers (assessment_id);
  `);

  // ── Audit log ────────────────────────────────────────────────────────────────
  // is_hidden_related flags entries that only the hidden admin should see.
  pgm.sql(`
    CREATE TABLE audit_logs (
      id                SERIAL PRIMARY KEY,
      entity_type       TEXT NOT NULL,
      entity_id         INTEGER,
      entity_label      TEXT,
      action            TEXT NOT NULL,
      field_changed     TEXT,
      old_value         TEXT,
      new_value         TEXT,
      description       TEXT,
      admin_role        TEXT NOT NULL,
      is_hidden_related BOOLEAN NOT NULL DEFAULT FALSE,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX idx_audit_created ON audit_logs (created_at DESC);
    CREATE INDEX idx_audit_hidden ON audit_logs (is_hidden_related);
    CREATE INDEX idx_audit_entity ON audit_logs (entity_type, entity_id);
  `);

  // ── updated_at triggers ──────────────────────────────────────────────────────
  pgm.sql(`
    CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
    BEGIN
      NEW.updated_at = now();
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);

  for (const table of [
    'exam_config', 'questions', 'question_options', 'guests',
    'hidden_answer_access', 'hidden_answer_config', 'assessments', 'assessment_answers',
  ]) {
    pgm.sql(`
      CREATE TRIGGER trg_${table}_updated_at
        BEFORE UPDATE ON ${table}
        FOR EACH ROW EXECUTE FUNCTION set_updated_at();
    `);
  }
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS assessment_answers CASCADE;
    DROP TABLE IF EXISTS assessments CASCADE;
    DROP TABLE IF EXISTS hidden_answer_config CASCADE;
    DROP TABLE IF EXISTS hidden_answer_access CASCADE;
    DROP TABLE IF EXISTS question_options CASCADE;
    DROP TABLE IF EXISTS questions CASCADE;
    DROP TABLE IF EXISTS guests CASCADE;
    DROP TABLE IF EXISTS audit_logs CASCADE;
    DROP TABLE IF EXISTS exam_config CASCADE;
    DROP FUNCTION IF EXISTS set_updated_at() CASCADE;
  `);
};
