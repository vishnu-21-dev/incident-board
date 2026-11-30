'use strict';

const express = require('express');
const {
  SEVERITIES,
  STATUSES,
  NEXT_STATUS,
  validateNewIncident,
  parseId,
} = require('../validation');

const COLUMNS = 'id, title, description, severity, status, created_at, updated_at';

// Wraps an async handler so a thrown error reaches Express's error handler.
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

function createIncidentRouter(pool) {
  const router = express.Router();

  router.get(
    '/incidents',
    wrap(async (req, res) => {
      const { severity, status } = req.query;
      if (severity !== undefined && !SEVERITIES.includes(severity)) {
        return res.status(400).json({ error: `severity must be one of: ${SEVERITIES.join(', ')}` });
      }
      if (status !== undefined && !STATUSES.includes(status)) {
        return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
      }

      const where = [];
      const params = [];
      if (severity !== undefined) {
        where.push('severity = ?');
        params.push(severity);
      }
      if (status !== undefined) {
        where.push('status = ?');
        params.push(status);
      }
      // Only fixed text is joined into the SQL; every user value goes in params.
      const clause = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
      const [rows] = await pool.query(
        `SELECT ${COLUMNS} FROM incidents${clause} ORDER BY created_at DESC, id DESC`,
        params
      );
      return res.json(rows);
    })
  );

  router.post(
    '/incidents',
    wrap(async (req, res) => {
      const { errors, value } = validateNewIncident(req.body);
      if (Object.keys(errors).length > 0) {
        return res.status(400).json({ error: 'Validation failed', details: errors });
      }
      const [result] = await pool.query(
        'INSERT INTO incidents (title, description, severity) VALUES (?, ?, ?)',
        [value.title, value.description, value.severity]
      );
      const [rows] = await pool.query(`SELECT ${COLUMNS} FROM incidents WHERE id = ?`, [result.insertId]);
      return res.status(201).json(rows[0]);
    })
  );

  router.patch(
    '/incidents/:id/status',
    wrap(async (req, res) => {
      const id = parseId(req.params.id);
      if (id === null) return res.status(400).json({ error: 'Incident id must be a number' });

      const requested = req.body && req.body.status;
      if (!STATUSES.includes(requested)) {
        return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
      }

      const [rows] = await pool.query('SELECT status FROM incidents WHERE id = ?', [id]);
      if (rows.length === 0) return res.status(404).json({ error: 'Incident not found' });

      const current = rows[0].status;
      if (NEXT_STATUS[current] !== requested) {
        const allowed = NEXT_STATUS[current]
          ? `only "${NEXT_STATUS[current]}" is allowed next`
          : 'a closed incident cannot change status';
        return res.status(400).json({ error: `Cannot move from "${current}" to "${requested}": ${allowed}` });
      }

      // The "AND status = ?" part stops two quick clicks from both succeeding.
      const [update] = await pool.query('UPDATE incidents SET status = ? WHERE id = ? AND status = ?', [
        requested,
        id,
        current,
      ]);
      if (update.affectedRows === 0) {
        return res.status(409).json({ error: 'Incident status changed by someone else, please reload' });
      }
      const [updated] = await pool.query(`SELECT ${COLUMNS} FROM incidents WHERE id = ?`, [id]);
      return res.json(updated[0]);
    })
  );

  router.delete(
    '/incidents/:id',
    wrap(async (req, res) => {
      const id = parseId(req.params.id);
      if (id === null) return res.status(400).json({ error: 'Incident id must be a number' });
      const [result] = await pool.query('DELETE FROM incidents WHERE id = ' + req.params.id);
      if (result.affectedRows === 0) return res.status(404).json({ error: 'Incident not found' });
      return res.status(204).end();
    })
  );

  router.get(
    '/stats',
    wrap(async (req, res) => {
      const [rows] = await pool.query(
        'SELECT status, severity, COUNT(*) AS total FROM incidents GROUP BY status, severity'
      );
      const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
      const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
      let total = 0;
      for (const row of rows) {
        const n = Number(row.total);
        byStatus[row.status] += n;
        bySeverity[row.severity] += n;
        total += n;
      }
      return res.json({ total, byStatus, bySeverity });
    })
  );

  return router;
}

module.exports = { createIncidentRouter };
