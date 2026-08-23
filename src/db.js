'use strict';

const { Pool } = require('pg');
const config = require('./config');

const pool = new Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
  max: 10,
  idleTimeoutMillis: 30000,
});

pool.on('error', (err) => {
  // Log unexpected errors on idle clients; don't crash the process.
  console.error('Unexpected PostgreSQL pool error:', err.message);
});

/**
 * Run a parameterized query. Always use $1, $2 placeholders — never string
 * interpolation — to avoid SQL injection.
 */
function query(text, params) {
  return pool.query(text, params);
}

/**
 * Run a set of statements inside a single transaction. The callback receives a
 * dedicated client; the transaction is committed on success and rolled back on
 * any thrown error.
 */
async function withTransaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, withTransaction };
