'use strict';
const settings = require('./config');

const isProd = settings.APP_ENV === 'production';
const configured = settings.ALLOWED_ORIGINS.split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
// "*" together with sign-in credentials would let any website talk to this API: never in production.
if (isProd && configured.includes('*')) {
  console.error('[SECURITY] ALLOWED_ORIGINS contains "*"; it is ignored in production. List the website address instead.');
}
const allowed = configured.filter((o) => !(isProd && o === '*'));

// Development: any private-network address (phones and laptops on the office network).
const DEV_PATTERN = /^https?:\/\/(localhost|127\.0\.0\.1|(10(?:\.\d{1,3}){3})|(192\.168(?:\.\d{1,3}){2})|(172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}))(:\d+)?$/;
// Vercel preview deployments (any *.vercel.app address). Anyone can publish a site there, so
// production only accepts them when ALLOW_VERCEL_PREVIEWS=true.
const VERCEL_PATTERN = /^https:\/\/[a-z0-9-]+\.vercel\.app$/;

const isAllowed = (origin) => allowed.includes('*') || allowed.includes(origin)
  || (settings.APP_ENV === 'development' && DEV_PATTERN.test(origin))
  || (settings.ALLOW_VERCEL_PREVIEWS && VERCEL_PATTERN.test(origin));

const ALLOWED_HEADERS = 'Authorization, Content-Type, Accept, Accept-Language';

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
    res.setHeader('Access-Control-Allow-Headers', ALLOWED_HEADERS);
    res.setHeader('Access-Control-Max-Age', '7200');
    if (!ok) require('./security').securityLog('cors_blocked', req);
    return res.status(ok ? 200 : 400).type('text/plain').send(ok ? 'OK' : 'Disallowed CORS origin');
  }
  return next();
};

module.exports.isAllowedOrigin = isAllowed;
