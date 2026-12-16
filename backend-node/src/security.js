'use strict';
// Security helpers: response headers, HTTPS, rate limiting, constant-time
// comparison and a log of suspicious activity. No extra packages are needed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const settings = require('./config');
const { AppError } = require('./errors');

const isProd = settings.APP_ENV === 'production';

// ── Headers ──────────────────────────────────────────────────────────────────
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  // The website (another origin) shows photos served from /media.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  // This server sends data and files, never pages: nothing in a response may load or run anything.
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (isProd) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

// Behind the host's proxy the original scheme is in X-Forwarded-Proto.
function requireHttps(req, res, next) {
  if (!isProd || req.path === '/health' || req.headers['x-forwarded-proto'] !== 'http') return next();
  if (req.method === 'GET' || req.method === 'HEAD') {
    const host = String(req.headers.host || '').replace(/[^a-zA-Z0-9.:-]/g, '');
    return res.redirect(308, `https://${host}${req.originalUrl}`);
  }
  return res.status(400).json({ detail: 'HTTPS is required' });
}

// Replies that carry private data must never be kept by a browser or a shared cache.
function noStore(req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  next();
}

// ── Suspicious-activity log ──────────────────────────────────────────────────
// One JSON line per event on the console (the Passenger log) and in DATA_DIR/security.log.
const LOG_FILE = path.join(settings.DATA_DIR, 'security.log');
const LOG_MAX = 5 * 1024 * 1024;
let logReady = false;

function securityLog(event, req, extra = {}) {
  const line = JSON.stringify({
    t: new Date().toISOString(),
    event,
    ip: req && req.ip,
    method: req && req.method,
    path: req && req.path,
    user: req && req.user && req.user.id,
    origin: req && req.headers && req.headers.origin,
    ...extra,
  });
  console.warn(`[SECURITY] ${line}`);
  try {
    if (!logReady) { fs.mkdirSync(settings.DATA_DIR, { recursive: true }); logReady = true; }
    try {
      if (fs.statSync(LOG_FILE).size > LOG_MAX) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    } catch { /* no log file yet */ }
    fs.appendFileSync(LOG_FILE, `${line}\n`);
  } catch { /* logging must never break a request */ }
}

// ── Rate limiting (fixed windows, kept in memory) ────────────────────────────
// Each app process counts on its own, which is enough to stop guessing attacks.
const buckets = new Map();
const MAX_BUCKETS = 50000;

function hit(key, max, windowMs) {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || bucket.reset <= now) {
    if (buckets.size >= MAX_BUCKETS) buckets.clear();
    bucket = { n: 0, reset: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.n += 1;
  return { ok: bucket.n <= max, retryAfter: Math.max(1, Math.ceil((bucket.reset - now) / 1000)) };
}
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) if (bucket.reset <= now) buckets.delete(key);
}, 60000).unref();

const tooMany = (retryAfter) => {
  const err = new AppError(429, 'Too many attempts. Please wait a while and try again.', 'RATE_LIMITED');
  err.retryAfter = retryAfter;
  return err;
};

// Use inside a route: guard(req, 'login', identifier, 8, 15 * 60000). Throws when over the limit.
function guard(req, name, key, max, windowMs) {
  const result = hit(`${name}:${String(key).slice(0, 200)}`, max, windowMs);
  if (!result.ok) {
    securityLog('rate_limited', req, { limiter: name });
    throw tooMany(result.retryAfter);
  }
}
const clearLimit = (name, key) => buckets.delete(`${name}:${String(key).slice(0, 200)}`);

// Middleware: every address gets a generous allowance across the whole API.
function rateLimitAll(max, windowMs, skip = () => false) {
  return (req, res, next) => {
    if (skip(req)) return next();
    const result = hit(`all:${req.ip}`, max, windowMs);
    if (result.ok) return next();
    securityLog('rate_limited', req, { limiter: 'all' });
    return next(tooMany(result.retryAfter));
  };
}

// ── Comparing secrets ────────────────────────────────────────────────────────
function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

module.exports = {
  isProd, securityHeaders, requireHttps, noStore, securityLog, guard, clearLimit, rateLimitAll, safeEqual,
};
