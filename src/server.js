'use strict';

const { loadConfig } = require('./config');
const { createPool, waitForDb, prepareDatabase } = require('./db');
const { createApp } = require('./app');

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error(`Configuration error: ${err.message}`);
    process.exit(1);
  }

  const pool = createPool(config.db);
  await waitForDb(pool);
  await prepareDatabase(pool);

  const app = createApp(pool);
  const server = app.listen(config.port, () => {
    console.log(`Incident Board listening on port ${config.port}`);
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down`);
    const force = setTimeout(() => process.exit(1), 10000);
    force.unref();
    server.close(async () => {
      await pool.end().catch(() => {});
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Fatal error during startup:', err.message);
  process.exit(1);
});
