'use strict';

const { createPool, waitForDb, runMigrations } = require('../src/db');

// Defaults match docker-compose.test.yml. CI overrides them with env vars.
function testDbConfig(env = process.env) {
  return {
    host: env.DB_HOST || '127.0.0.1',
    port: Number(env.DB_PORT || 3307),
    user: env.DB_USER || 'test_user',
    password: env.DB_PASSWORD || 'test_password',
    database: env.DB_NAME || 'incident_board_test',
  };
}

async function setupTestDb() {
  const pool = createPool(testDbConfig());
  await waitForDb(pool, { attempts: 20, delayMs: 1500, log: { warn() {} } });
  await runMigrations(pool);
  return pool;
}

async function insertIncident(pool, { title = 'Test incident', description = '', severity = 'low', status = 'open' } = {}) {
  const [result] = await pool.query(
    'INSERT INTO incidents (title, description, severity, status) VALUES (?, ?, ?, ?)',
    [title, description, severity, status]
  );
  return result.insertId;
}

module.exports = { testDbConfig, setupTestDb, insertIncident };
