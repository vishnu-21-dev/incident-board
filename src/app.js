'use strict';

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const { createMetrics } = require('./metrics');
const { createIncidentRouter } = require('./routes/incidents');

function createApp(pool) {
  const app = express();
  const metrics = createMetrics();

  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", 'https://fonts.googleapis.com'],
          'font-src': ['https://fonts.gstatic.com'],
          'img-src': ["'self'", 'data:'],
          'connect-src': ["'self'"],
          'object-src': ["'none'"],
          'frame-ancestors': ["'none'"],
          // The app is served over plain http on localhost and in minikube.
          'upgrade-insecure-requests': null,
        },
      },
    })
  );
  app.use(metrics.requestMiddleware);
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/ready', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'not ready', error: 'Database connection failed' });
    }
  });

  app.get('/metrics', async (req, res) => {
    try {
      await metrics.refreshIncidentGauge(pool);
    } catch {
      // Still serve the other metrics if the database is down.
    }
    res.set('Content-Type', metrics.register.contentType);
    res.send(await metrics.register.metrics());
  });

  app.use('/api', createIncidentRouter(pool));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Error handler: bad JSON gets 400, everything else gets a generic 500.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Request body is not valid JSON' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request body too large' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp };
