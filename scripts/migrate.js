'use strict';

/**
 * Programmatic migration runner.
 *
 * Using the node-pg-migrate API (rather than its bare CLI) lets us apply the
 * exact same SSL settings the app uses — important on Railway, whose managed
 * PostgreSQL presents a certificate that must be accepted with
 * rejectUnauthorized:false.
 *
 * Usage:
 *   node scripts/migrate.js        # migrate up to latest
 *   node scripts/migrate.js down   # roll back one migration
 */

const path = require('path');
const pgMigrate = require('node-pg-migrate');
const config = require('../src/config');

// node-pg-migrate v9 exports the programmatic runner as `runner`; older
// versions exposed it as the module default. Support both.
const migrate = pgMigrate.runner || pgMigrate.default || pgMigrate;

const direction = process.argv[2] === 'down' ? 'down' : 'up';

async function main() {
  await migrate({
    databaseUrl: {
      connectionString: config.databaseUrl,
      ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
    },
    dir: path.join(__dirname, '..', 'migrations'),
    direction,
    count: direction === 'down' ? 1 : Infinity,
    migrationsTable: 'pgmigrations',
    verbose: true,
  });
  console.log(`Migrations (${direction}) complete.`);
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
