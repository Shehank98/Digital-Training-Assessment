'use strict';

const db = require('../db');

/**
 * Record an audit entry.
 *
 * @param {object} entry
 * @param {string} entry.entityType   e.g. 'question', 'question_option', 'guest', 'hidden_access', 'hidden_code'
 * @param {number} [entry.entityId]
 * @param {string} [entry.entityLabel] human-friendly label, e.g. 'Question 12'
 * @param {string} entry.action       'create' | 'update' | 'delete'
 * @param {string} [entry.fieldChanged]
 * @param {string} [entry.oldValue]
 * @param {string} [entry.newValue]
 * @param {string} [entry.description]
 * @param {string} entry.adminRole    'NORMAL_ADMIN' | 'HIDDEN_ADMIN'
 * @param {boolean} [entry.isHiddenRelated]
 * @param {object} [client]           optional pg client for transactional writes
 */
async function log(entry, client) {
  const runner = client || db;
  await runner.query(
    `INSERT INTO audit_logs
       (entity_type, entity_id, entity_label, action, field_changed,
        old_value, new_value, description, admin_role, is_hidden_related)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      entry.entityType,
      entry.entityId ?? null,
      entry.entityLabel ?? null,
      entry.action,
      entry.fieldChanged ?? null,
      entry.oldValue ?? null,
      entry.newValue ?? null,
      entry.description ?? null,
      entry.adminRole,
      entry.isHiddenRelated === true,
    ]
  );
}

/**
 * Fetch audit entries.
 * @param {object} opts
 * @param {boolean} opts.includeHidden  when false, hidden-related entries are excluded
 * @param {number}  [opts.limit]
 */
async function list({ includeHidden, limit = 200 }) {
  const where = includeHidden ? '' : 'WHERE is_hidden_related = FALSE';
  const hiddenCol = includeHidden ? ', is_hidden_related' : '';
  const { rows } = await db.query(
    `SELECT id, entity_type, entity_id, entity_label, action, field_changed,
            old_value, new_value, description, admin_role, created_at${hiddenCol}
       FROM audit_logs
       ${where}
       ORDER BY created_at DESC
       LIMIT $1`,
    [limit]
  );
  return rows;
}

module.exports = { log, list };
