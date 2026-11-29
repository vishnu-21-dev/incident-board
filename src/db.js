'use strict';

const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');
const LOCK_NAME = 'incident_board_boot';

// [title, description, severity, status, hours ago]
const SEED_INCIDENTS = [
  ['Suspicious login from unknown IP', 'Admin account signed in from a country the team has never worked from.', 'high', 'open', 3],
  ['Phishing email reported by finance', 'Finance received a fake invoice email asking for a bank detail change.', 'high', 'investigating', 26],
  ['Port scan detected on web server', 'Firewall logged sequential connection attempts on ports 1-1024 from one address.', 'medium', 'open', 9],
  ['Outdated TLS version on staging', 'Staging load balancer still accepts TLS 1.0 connections.', 'low', 'open', 72],
  ['Laptop lost during travel', 'Employee reported a company laptop missing at the airport. Disk encryption was on.', 'medium', 'investigating', 50],
  ['Repeated failed SSH logins', 'More than 400 failed SSH attempts against the bastion host in one hour.', 'medium', 'closed', 120],
  ['Malware alert on reception PC', 'Antivirus quarantined a macro-enabled document opened by the front desk.', 'high', 'closed', 200],
  ['Shared password found in wiki', 'A shared service password was pasted into an internal wiki page.', 'low', 'closed', 300],
];

function createPool(dbConfig) {
  return mysql.createPool({
    host: dbConfig.host,
    port: dbConfig.port,
    user: dbConfig.user,
    password: dbConfig.password,
    database: dbConfig.database,
    waitForConnections: true,
    connectionLimit: 10,
    charset: 'utf8mb4',
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Keeps trying until MySQL answers, so the app can start before the database.
async function waitForDb(pool, { attempts = 30, delayMs = 2000, log = console } = {}) {
  for (let i = 1; i <= attempts; i += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      log.warn(`Database not ready (attempt ${i}/${attempts}): ${err.code || err.message}`);
      if (i === attempts) throw err;
      await sleep(delayMs);
    }
  }
}

// Runs every .sql file in /migrations in name order. Each file uses
// CREATE TABLE IF NOT EXISTS, so running them again is harmless.
async function runMigrations(pool) {
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    await pool.query(sql);
  }
}

async function seedIfEmpty(pool) {
  const [[{ total }]] = await pool.query('SELECT COUNT(*) AS total FROM incidents');
  if (total > 0) return false;
  for (const [title, description, severity, status, hoursAgo] of SEED_INCIDENTS) {
    await pool.query(
      'INSERT INTO incidents (title, description, severity, status, created_at) ' +
        'VALUES (?, ?, ?, ?, NOW() - INTERVAL ? HOUR)',
      [title, description, severity, status, hoursAgo]
    );
  }
  return true;
}

// Migration and seeding run under a MySQL named lock, so two app replicas
// starting at the same moment do not both seed the table.
async function prepareDatabase(pool, { seed = true } = {}) {
  const conn = await pool.getConnection();
  try {
    await conn.query('SELECT GET_LOCK(?, 30)', [LOCK_NAME]);
    await runMigrations(pool);
    if (seed) await seedIfEmpty(pool);
  } finally {
    try {
      await conn.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]);
    } finally {
      conn.release();
    }
  }
}

module.exports = { createPool, waitForDb, runMigrations, seedIfEmpty, prepareDatabase, SEED_INCIDENTS };
