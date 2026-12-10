'use strict';
const settings = require('./config');

const allowed = settings.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);
// Development: any private-network address (phones and laptops on the office
// network). Production: the listed origins plus Vercel preview deployments.
const pattern = settings.APP_ENV === 'development'
  ? /^https?:\/\/(localhost|127\.0\.0\.1|(10(?:\.\d{1,3}){3})|(192\.168(?:\.\d{1,3}){2})|(172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}))(:\d+)?$/
  : /^https:\/\/[a-z0-9-]+\.vercel\.app$/;

const isAllowed = (origin) => allowed.includes('*') || allowed.includes(origin) || pattern.test(origin);

module.exports = (req, res, next) => {
  const { origin } = req.headers;
  if (!origin) return next();
  const ok = isAllowed(origin);
  res.setHeader('Vary', 'Origin');
  if (ok) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  // Preflight
  if (req.method === 'OPTIONS' && req.headers['access-control-request-method']) {
    res.setHeader('Access-Control-Allow-Methods', 'DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || '*');
    res.setHeader('Access-Control-Max-Age', '7200');
    return res.status(ok ? 200 : 400).type('text/plain').send(ok ? 'OK' : 'Disallowed CORS origin');
  }
  return next();
};
