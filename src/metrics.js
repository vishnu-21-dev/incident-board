'use strict';

const client = require('prom-client');
const { SEVERITIES, STATUSES } = require('./validation');

// Each app gets its own registry, so tests can create many apps
// without "metric already registered" errors.
function createMetrics() {
  const register = new client.Registry();
  client.collectDefaultMetrics({ register });

  const httpRequestsTotal = new client.Counter({
    name: 'http_requests_total',
    help: 'Total HTTP requests',
    labelNames: ['method', 'route', 'status_code'],
    registers: [register],
  });

  const httpRequestDuration = new client.Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status_code'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [register],
  });

  const incidentsCurrent = new client.Gauge({
    name: 'incidents_current',
    help: 'Current number of incidents by status and severity',
    labelNames: ['status', 'severity'],
    registers: [register],
  });

  async function refreshIncidentGauge(pool) {
    const [rows] = await pool.query(
      'SELECT status, severity, COUNT(*) AS total FROM incidents GROUP BY status, severity'
    );
    incidentsCurrent.reset();
    for (const status of STATUSES) {
      for (const severity of SEVERITIES) {
        incidentsCurrent.set({ status, severity }, 0);
      }
    }
    for (const row of rows) {
      incidentsCurrent.set({ status: row.status, severity: row.severity }, Number(row.total));
    }
  }

  function requestMiddleware(req, res, next) {
    const end = httpRequestDuration.startTimer();
    res.on('finish', () => {
      const route = req.route ? `${req.baseUrl}${req.route.path}` : 'unmatched';
      const labels = { method: req.method, route, status_code: res.statusCode };
      httpRequestsTotal.inc(labels);
      end(labels);
    });
    next();
  }

  return { register, refreshIncidentGauge, requestMiddleware };
}

module.exports = { createMetrics };
