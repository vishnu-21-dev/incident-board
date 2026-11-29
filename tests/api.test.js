'use strict';

const request = require('supertest');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { seedIfEmpty, SEED_INCIDENTS } = require('../src/db');
const { setupTestDb, insertIncident } = require('./helpers');

let pool;
let app;

beforeAll(async () => {
  pool = await setupTestDb();
  app = createApp(pool);
});

beforeEach(async () => {
  await pool.query('TRUNCATE TABLE incidents');
});

afterAll(async () => {
  await pool.end();
});

describe('config', () => {
  test('fails fast and names the missing variables', () => {
    expect(() => loadConfig({})).toThrow(/DB_HOST.*DB_USER.*DB_PASSWORD.*DB_NAME/);
  });

  test('uses defaults for PORT and DB_PORT', () => {
    const cfg = loadConfig({ DB_HOST: 'h', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'n' });
    expect(cfg.port).toBe(3000);
    expect(cfg.db.port).toBe(3306);
  });
});

describe('seeding', () => {
  test('inserts 8 incidents on an empty table and only once', async () => {
    expect(await seedIfEmpty(pool)).toBe(true);
    const [[{ total }]] = await pool.query('SELECT COUNT(*) AS total FROM incidents');
    expect(total).toBe(SEED_INCIDENTS.length);
    expect(total).toBe(8);
    expect(await seedIfEmpty(pool)).toBe(false);
    const [[after]] = await pool.query('SELECT COUNT(*) AS total FROM incidents');
    expect(after.total).toBe(8);
  });
});

describe('POST /api/incidents', () => {
  test('creates an incident with default status open', async () => {
    const res = await request(app)
      .post('/api/incidents')
      .send({ title: '  Odd login  ', description: 'From abroad', severity: 'high' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ title: 'Odd login', description: 'From abroad', severity: 'high', status: 'open' });
    expect(res.body.id).toBeGreaterThan(0);
  });

  test('allows a missing description', async () => {
    const res = await request(app).post('/api/incidents').send({ title: 'No desc', severity: 'low' });
    expect(res.status).toBe(201);
    expect(res.body.description).toBe('');
  });

  test('rejects missing title and bad severity with clear messages', async () => {
    const res = await request(app).post('/api/incidents').send({ severity: 'critical' });
    expect(res.status).toBe(400);
    expect(res.body.details.title).toMatch(/required/i);
    expect(res.body.details.severity).toMatch(/low, medium, high/);
  });

  test('rejects a title longer than 120 characters', async () => {
    const res = await request(app).post('/api/incidents').send({ title: 'a'.repeat(121), severity: 'low' });
    expect(res.status).toBe(400);
    expect(res.body.details.title).toMatch(/120/);
  });

  test('rejects a description longer than 1000 characters', async () => {
    const res = await request(app)
      .post('/api/incidents')
      .send({ title: 'ok', description: 'a'.repeat(1001), severity: 'low' });
    expect(res.status).toBe(400);
    expect(res.body.details.description).toMatch(/1000/);
  });

  test('rejects invalid JSON with 400', async () => {
    const res = await request(app).post('/api/incidents').set('Content-Type', 'application/json').send('{bad json');
    expect(res.status).toBe(400);
  });

  test('stores quotes safely (parameterized query)', async () => {
    const title = "Robert'); DROP TABLE incidents;--";
    const res = await request(app).post('/api/incidents').send({ title, severity: 'low' });
    expect(res.status).toBe(201);
    const list = await request(app).get('/api/incidents');
    expect(list.body[0].title).toBe(title);
  });
});

describe('GET /api/incidents', () => {
  beforeEach(async () => {
    await insertIncident(pool, { title: 'A', severity: 'high', status: 'open' });
    await insertIncident(pool, { title: 'B', severity: 'high', status: 'closed' });
    await insertIncident(pool, { title: 'C', severity: 'low', status: 'open' });
  });

  test('lists everything', async () => {
    const res = await request(app).get('/api/incidents');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(3);
  });

  test('filters by severity', async () => {
    const res = await request(app).get('/api/incidents?severity=high');
    expect(res.body.map((i) => i.title).sort()).toEqual(['A', 'B']);
  });

  test('filters by status', async () => {
    const res = await request(app).get('/api/incidents?status=open');
    expect(res.body.map((i) => i.title).sort()).toEqual(['A', 'C']);
  });

  test('combines both filters', async () => {
    const res = await request(app).get('/api/incidents?severity=high&status=closed');
    expect(res.body.map((i) => i.title)).toEqual(['B']);
  });

  test('rejects unknown filter values', async () => {
    expect((await request(app).get('/api/incidents?severity=extreme')).status).toBe(400);
    expect((await request(app).get('/api/incidents?status=done')).status).toBe(400);
  });
});

describe('PATCH /api/incidents/:id/status', () => {
  test('allows open -> investigating -> closed', async () => {
    const id = await insertIncident(pool, { status: 'open' });
    const first = await request(app).patch(`/api/incidents/${id}/status`).send({ status: 'investigating' });
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('investigating');
    const second = await request(app).patch(`/api/incidents/${id}/status`).send({ status: 'closed' });
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('closed');
  });

  test('rejects skipping a step (open -> closed)', async () => {
    const id = await insertIncident(pool, { status: 'open' });
    const res = await request(app).patch(`/api/incidents/${id}/status`).send({ status: 'closed' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/investigating/);
  });

  test('rejects going backwards', async () => {
    const id = await insertIncident(pool, { status: 'investigating' });
    const res = await request(app).patch(`/api/incidents/${id}/status`).send({ status: 'open' });
    expect(res.status).toBe(400);
  });

  test('rejects any change from closed', async () => {
    const id = await insertIncident(pool, { status: 'closed' });
    const res = await request(app).patch(`/api/incidents/${id}/status`).send({ status: 'open' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/closed/);
  });

  test('rejects an unknown status, a bad id, and a missing incident', async () => {
    const id = await insertIncident(pool);
    expect((await request(app).patch(`/api/incidents/${id}/status`).send({ status: 'done' })).status).toBe(400);
    expect((await request(app).patch('/api/incidents/abc/status').send({ status: 'investigating' })).status).toBe(400);
    expect((await request(app).patch('/api/incidents/999999/status').send({ status: 'investigating' })).status).toBe(404);
  });
});

describe('DELETE /api/incidents/:id', () => {
  test('deletes an incident', async () => {
    const id = await insertIncident(pool);
    expect((await request(app).delete(`/api/incidents/${id}`)).status).toBe(204);
    expect((await request(app).get('/api/incidents')).body).toHaveLength(0);
  });

  test('returns 404 for a missing incident and 400 for a bad id', async () => {
    expect((await request(app).delete('/api/incidents/999999')).status).toBe(404);
    expect((await request(app).delete('/api/incidents/xyz')).status).toBe(400);
  });
});

describe('GET /api/stats', () => {
  test('counts by status and severity, with zeros for empty groups', async () => {
    await insertIncident(pool, { severity: 'high', status: 'open' });
    await insertIncident(pool, { severity: 'high', status: 'open' });
    await insertIncident(pool, { severity: 'low', status: 'closed' });
    const res = await request(app).get('/api/stats');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      total: 3,
      byStatus: { open: 2, investigating: 0, closed: 1 },
      bySeverity: { low: 1, medium: 0, high: 2 },
    });
  });
});

describe('health, ready and metrics', () => {
  test('GET /health returns ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  test('GET /ready returns 200 when the database works', async () => {
    const res = await request(app).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
  });

  test('GET /ready returns 503 when the database is down', async () => {
    const brokenPool = { query: async () => { throw new Error('down'); } };
    const res = await request(createApp(brokenPool)).get('/ready');
    expect(res.status).toBe(503);
  });

  test('GET /metrics contains the custom metric names and live counts', async () => {
    await insertIncident(pool, { severity: 'high', status: 'open' });
    await request(app).get('/api/incidents');
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toContain('http_requests_total');
    expect(res.text).toContain('http_request_duration_seconds');
    expect(res.text).toContain('incidents_current');
    expect(res.text).toContain('incidents_current{status="open",severity="high"} 1');
    expect(res.text).toContain('process_cpu_user_seconds_total');
    expect(res.text).toMatch(/http_requests_total\{method="GET",route="\/api\/incidents",status_code="200"\}/);
  });
});

describe('security headers', () => {
  test('sets helmet headers and hides x-powered-by', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
  });
});
