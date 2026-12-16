'use strict';
const fs = require('fs');
const express = require('express');
const compression = require('compression');
const settings = require('./config');
const db = require('./db');
const cors = require('./cors');
const { auth } = require('./auth');
const { errorHandler } = require('./errors');
const { applySqlMigrations } = require('./migrate');
const { probeGemini } = require('./ai/providers');
const { requireHttps, securityHeaders, noStore, rateLimitAll } = require('./security');

const API = '/api/v1';

function createApp() {
  const app = express();
  app.set('query parser', 'simple');
  // Count only the host's own proxy: a visitor-supplied X-Forwarded-For must never pick the address we rate-limit and log.
  app.set('trust proxy', settings.TRUST_PROXY);
  app.disable('x-powered-by');
  app.disable('etag');

  app.use(requireHttps);
  app.use(securityHeaders);
  app.use(cors);
  // Payment providers (Safaricom, Flutterwave) call from their own servers, so they get no per-address limit.
  app.use(rateLimitAll(1500, 60000, (req) => req.path.startsWith(`${API}/payments/mpesa/callback`)
    || req.path.startsWith(`${API}/payments/card/webhook`) || req.path === '/health'));
  app.use(compression({ threshold: 800, level: 5 }));
  // Payment providers' calls are read raw: they must be answered even when the body is not JSON.
  app.use([`${API}/payments/mpesa/callback`, `${API}/payments/card/webhook`], express.raw({ type: () => true, limit: '1mb' }));
  app.use(express.json({ limit: '12mb', strict: false }));
  // Data behind a sign-in is never stored by a browser or a shared cache.
  app.use(API, noStore);

  const health = () => ({ status: 'ok', env: settings.APP_ENV, version: '1.0.0' });
  app.get('/health', (req, res) => res.json(health()));
  app.get(`${API}/health`, (req, res) => res.json(health()));
  // Is the assistant's Gemini key set and accepted by Google? Never shows the key.
  // Each call reaches Google, so only signed-in administrators may make it.
  app.get('/health/ai', auth('admin'), (req, res, next) => probeGemini().then((gemini) => res.json({ gemini })).catch(next));
  app.get('/', (req, res) => res.json({ name: settings.APP_NAME, docs: '/api/docs', health: '/health' }));

  app.use(API, require('./routes').express);

  fs.mkdirSync(settings.MEDIA_DIR, { recursive: true });
  app.use('/media', express.static(settings.MEDIA_DIR, { fallthrough: true }));

  app.use((req, res) => res.status(404).json({ detail: 'Not Found' }));
  app.use(errorHandler);
  return app;
}

// Apply the SQL migrations; if the database is down, keep trying in the background.
async function setupDatabase(delay = 30000) {
  if (!settings.RUN_MIGRATIONS) return;
  try {
    const n = await applySqlMigrations();
    console.log(`${n} migration file(s) applied`);
  } catch (e) {
    console.error('DATABASE UNREACHABLE - the API is up but data requests will fail. '
      + `Check DATABASE_URL. Reason: ${e.code || ''} ${e.message}`);
    setTimeout(() => setupDatabase(Math.min(delay * 2, 300000)), delay).unref();
  }
}

function start() {
  const missing = ['DATABASE_URL', 'JWT_SECRET'].filter((k) => !settings[k]);
  if (missing.length) {
    // Refuse to run with a blank signing secret: anyone could forge a sign-in.
    console.error(`Missing setting(s): ${missing.join(', ')}. Add them to .env or the app's environment variables.`);
    process.exit(1);
  }
  if (settings.APP_ENV === 'production' && settings.JWT_SECRET.length < 32) {
    // A short signing secret can be guessed offline from any one token.
    console.error('JWT_SECRET is too short for production. Use at least 32 random characters (for example: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))").');
    process.exit(1);
  }
  const app = createApp();
  const port = process.env.PORT || 8000; // cPanel (Passenger) provides PORT
  const server = app.listen(port, () => console.log(`Printex API listening on ${port}`));
  setupDatabase();
  const stop = () => server.close(() => db.end().finally(() => process.exit(0)));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e));
  return server;
}

module.exports = { createApp, start };
