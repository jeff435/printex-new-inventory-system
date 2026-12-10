'use strict';
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const settings = require('./config');
const db = require('./db');
const { unauthorized, forbidden } = require('./errors');

// ── Passwords and tokens (compatible with the Python backend) ────────────────
// bcrypt only reads the first 72 bytes.
const first72 = (s) => Buffer.from(s, 'utf8').subarray(0, 72).toString('utf8');
const hashPassword = (plain) => bcrypt.hash(first72(plain), 12);
const verifyPassword = (plain, hashed) => bcrypt.compare(first72(plain), hashed);

const createAccessToken = (userId, role) => jwt.sign(
  { sub: userId, role, type: 'access' },
  settings.JWT_SECRET,
  { algorithm: settings.JWT_ALGORITHM, expiresIn: Math.round(settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60) },
);
const createRefreshToken = () => crypto.randomBytes(64).toString('base64url');
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

function decodeAccessToken(token) {
  try {
    const payload = jwt.verify(token, settings.JWT_SECRET, { algorithms: [settings.JWT_ALGORITHM] });
    return payload.type === 'access' ? payload : null;
  } catch {
    return null;
  }
}

const isoAfter = (ms) => new Date(Date.now() + ms).toISOString().replace('Z', '000+00:00');
const refreshTokenExpiry = () => isoAfter(settings.REFRESH_TOKEN_EXPIRE_DAYS * 86400000);
const isExpired = (iso) => Date.now() > Date.parse(iso);

// ── Who is calling ───────────────────────────────────────────────────────────
// For reads only, remember the user for 20 s (saves a database round trip).
const USER_TTL = 20000;
const cache = new Map();

async function currentUser(req) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) throw unauthorized('Authentication required');
  const payload = decodeAccessToken(match[1].trim());
  if (!payload) throw unauthorized('Invalid or expired token');

  const uid = payload.sub;
  const cacheable = req.method === 'GET' || req.method === 'HEAD';
  if (cacheable) {
    const hit = cache.get(uid);
    if (hit && hit.until > Date.now()) return { ...hit.user };
  } else {
    cache.delete(uid);
  }

  const user = await db.get('users', uid);
  if (!user) throw unauthorized('User not found');
  if (user.status !== 'active') {
    cache.delete(uid);
    throw unauthorized('Account is suspended or inactive');
  }
  if (cacheable) {
    if (cache.size > 500) cache.clear();
    cache.set(uid, { until: Date.now() + USER_TTL, user: { ...user } });
  }
  return user;
}

const STAFF = ['super_admin', 'director', 'secretary'];
const ROLES = {
  any: null,
  admin: ['super_admin'],
  manager: ['super_admin', 'director', 'branch_manager', 'inventory_manager'],
  driver: ['super_admin', 'driver'],
  managerOrDriver: ['super_admin', 'director', 'branch_manager', 'inventory_manager', 'driver'],
  managerOrDirector: ['super_admin', 'branch_manager', 'inventory_manager', 'director'],
  catalog: ['super_admin', 'director', 'secretary', 'branch_manager', 'inventory_manager'],
  director: ['super_admin', 'director'],
  secretary: STAFF,
  staff: STAFF,
};

// Express middleware: auth('staff'), auth('any'), auth('optional')
function auth(level) {
  if (level !== 'optional' && !(level in ROLES)) throw new Error(`Unknown auth level ${level}`);
  return (req, res, next) => {
    currentUser(req).then((user) => {
      const allowed = ROLES[level];
      if (allowed && !allowed.includes(user.role)) {
        throw forbidden(`Requires role: ${allowed.join(', ')}`);
      }
      req.user = user;
      next();
    }).catch((err) => {
      if (level === 'optional') { req.user = null; next(); } else next(err);
    });
  };
}

module.exports = {
  auth, STAFF, hashPassword, verifyPassword, createAccessToken, createRefreshToken, hashToken,
  refreshTokenExpiry, isExpired, isoAfter,
};
