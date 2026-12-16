'use strict';
// Port of backend/app/auth/router.py
const db = require('../db');
const v = require('../validate');
const {
  STAFF, hashPassword, verifyPassword, createAccessToken, createRefreshToken, hashToken,
  refreshTokenExpiry, isExpired,
} = require('../auth');
const { generateOtp, otpExpiry, sendOtpSms, sendOtpEmail } = require('../notifications');
const { conflict, unauthorized, notFound, invalid, forbidden } = require('../errors');
const { guard, clearLimit, safeEqual, securityLog } = require('../security');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const FIFTEEN_MIN = 15 * 60000;
// Checked when the account does not exist, so a wrong name and a wrong password take equally long to refuse.
let dummyHash;
const burnPasswordCheck = async (plain) => {
  if (!dummyHash) dummyHash = await bcrypt.hash(crypto.randomBytes(16).toString('hex'), 12);
  await bcrypt.compare(String(plain).slice(0, 72), dummyHash);
};
const MAX_PASSWORD = 128;

const userOut = (u) => ({
  id: u.id, full_name: u.full_name, phone: u.phone, email: u.email, role: u.role,
  is_phone_verified: u.is_phone_verified, is_email_verified: u.is_email_verified, avatar_url: u.avatar_url,
});
const userAdminOut = (u) => ({ ...userOut(u), status: u.status, created_by_id: u.created_by_id });

// ── Field rules (backend/app/auth/schemas.py) ────────────────────────────────
function normalisePhone(value) {
  const s = value.replace(/\s+/g, '');
  if (s.startsWith('+254')) return s;
  if (s.startsWith('254') && s.length > 9) return `+${s}`;
  if (s.startsWith('0') && s.length >= 10) return `+254${s.slice(1)}`;
  return s;
}
const identifier = (value) => (value.trim().includes('@') ? value.trim() : normalisePhone(value.trim()));
const password = v.str({
  check: (s) => {
    if ([...s].length < 8) throw new v.ValueError('Password must be at least 8 characters');
    if ([...s].length > MAX_PASSWORD) throw new v.ValueError(`Password must be at most ${MAX_PASSWORD} characters`);
    return s;
  },
});
const staffPhone = (value) => {
  const s = value.replace(/\s+/g, '');
  if (s.startsWith('+254')) return s;
  if (s.startsWith('0')) return `+254${s.slice(1)}`;
  throw new v.ValueError('Invalid Kenyan phone number');
};
const staffCreate = (req) => v.body(req, {
  full_name: v.str(),
  phone: v.opt(v.str({ check: staffPhone })),
  email: v.opt(v.email()),
  password,
}, (data) => {
  if (!data.phone && !data.email) throw new v.ValueError('Either phone or email is required');
});

// ── Sessions ─────────────────────────────────────────────────────────────────
async function startSession(conn, user) {
  const refresh = createRefreshToken();
  await conn.insert('refresh_tokens', { user_id: user.id, token_hash: hashToken(refresh), expires_at: refreshTokenExpiry() });
  return {
    access_token: createAccessToken(user.id, user.role),
    refresh_token: refresh,
    token_type: 'bearer',
    user: userOut(user),
  };
}
const revokeAllSessions = (conn, userId) => conn.q(
  'UPDATE refresh_tokens SET is_revoked = true, updated_at = now() WHERE user_id = $1 AND is_revoked = false', [userId],
);

// Match a typed phone number or email address (emails ignore capital letters).
async function findByIdentifier(value) {
  const [user] = await db.find('users', 'WHERE phone = $1 OR lower(email) = $2 LIMIT 1', [value, value.toLowerCase()]);
  return user || null;
}
const latestOtp = async (conn, where, params) => (
  await conn.find('otp_codes', `WHERE ${where} ORDER BY created_at DESC LIMIT 1`, params))[0] || null;

// A super_admin may act on anyone but themselves; a director only on secretaries.
function canManage(actor, target) {
  if (actor.id === target.id) return false;
  if (actor.role === 'super_admin') return true;
  if (actor.role === 'director') return target.role === 'secretary';
  return false;
}
async function managedUser(userId, actor) {
  const target = await db.get('users', userId);
  if (!target) throw notFound('User');
  if (actor.id === target.id) {
    throw forbidden('You cannot perform this action on your own account. Use your profile settings instead.');
  }
  if (!canManage(actor, target)) {
    if (actor.role === 'director') throw forbidden('As a director you can only manage secretary accounts.');
    throw forbidden('You are not permitted to manage this account.');
  }
  return target;
}

async function createStaff(body, role, creator) {
  const where = db.where();
  const any = [];
  if (body.phone) any.push(`phone = ${where.param(body.phone)}`);
  if (body.email) any.push(`email = ${where.param(body.email)}`);
  if (await db.one(`SELECT id FROM users WHERE ${any.join(' OR ')} LIMIT 1`, where.params)) {
    throw conflict('An account with this phone or email already exists');
  }
  return userAdminOut(await db.insert('users', {
    full_name: body.full_name,
    phone: body.phone,
    email: body.email,
    password_hash: await hashPassword(body.password),
    role,
    is_phone_verified: Boolean(body.phone),
    is_email_verified: Boolean(body.email),
    created_by_id: creator.id,
  }));
}

const addressOut = (a) => ({
  id: a.id, user_id: a.user_id, label: a.label, full_name: a.full_name, phone: a.phone, street: a.street,
  area: a.area, city: a.city, county: a.county,
  latitude: a.latitude === null ? null : Number(a.latitude),
  longitude: a.longitude === null ? null : Number(a.longitude),
  delivery_instructions: a.delivery_instructions, is_default: a.is_default,
});

module.exports = (r) => {
  r.post('/auth/register', 'public', async (req) => {
    v.body(req, { full_name: v.str(), phone: v.opt(v.str()), email: v.opt(v.email()), password });
    throw forbidden('Public sign-up is disabled. Printex accounts are created by an administrator.');
  });

  r.post('/auth/google', 'public', async (req) => {
    v.body(req, { id_token: v.str() });
    throw forbidden('Google sign-in is disabled. Printex accounts are created by an administrator.');
  });

  r.post('/auth/login', 'public', async (req) => {
    const body = v.body(req, { identifier: v.str({ check: identifier }), password: v.str() });
    const id = body.identifier.trim().slice(0, 200);
    // Too many guesses from one address, or against one account, are refused before any password is checked.
    guard(req, 'login-ip', req.ip, 20, FIFTEEN_MIN);
    guard(req, 'login-id', id.toLowerCase(), 8, FIFTEEN_MIN);
    if (body.password.length > 1024) throw unauthorized('Invalid credentials');
    const [user] = await db.find('users', 'WHERE phone = $1 OR lower(email) = $2 LIMIT 1', [id, id.toLowerCase()]);
    if (!user || !user.password_hash) {
      await burnPasswordCheck(body.password);
      securityLog('login_failed', req, { reason: 'unknown_account' });
      throw unauthorized('Invalid credentials');
    }
    if (!(await verifyPassword(body.password, user.password_hash))) {
      securityLog('login_failed', req, { reason: 'wrong_password', target: user.id });
      throw unauthorized('Invalid credentials');
    }
    if (!STAFF.includes(user.role)) {
      throw unauthorized('This system is for Printex staff only (administrator, director, or secretary).');
    }
    clearLimit('login-id', id.toLowerCase());
    return startSession(db, user);
  });

  r.post('/auth/login/verify', 'public', async (req) => {
    const body = v.body(req, { identifier: v.str(), code: v.str() });
    const ident = identifier(body.identifier).slice(0, 200);
    guard(req, 'otp-ip', req.ip, 30, FIFTEEN_MIN);
    guard(req, 'otp-id', ident.toLowerCase(), 5, FIFTEEN_MIN);
    const user = await findByIdentifier(ident);
    if (!user) throw unauthorized('Invalid credentials');
    const otp = await latestOtp(db, "user_id = $1 AND purpose = 'login' AND is_used = false", [user.id]);
    if (!otp || isExpired(otp.expires_at)) throw invalid('Code expired — please log in again');
    if (!safeEqual(otp.code, body.code)) {
      securityLog('otp_failed', req, { purpose: 'login', target: user.id });
      throw invalid('Incorrect code');
    }
    return db.tx(async (t) => {
      await t.update('otp_codes', otp, { is_used: true });
      await revokeAllSessions(t, user.id);
      return startSession(t, user);
    });
  });

  r.post('/auth/resend-otp', 'any', async (req) => {
    const { channel } = v.body(req, { channel: v.str() });
    const { user } = req;
    if (channel !== 'phone' && channel !== 'email') throw invalid("channel must be 'phone' or 'email'");
    const phone = channel === 'phone';
    const target = phone ? user.phone : user.email;
    if (!target) throw invalid(phone ? 'No phone number on file' : 'No email on file');
    if (phone ? user.is_phone_verified : user.is_email_verified) {
      return { success: true, message: `${phone ? 'Phone' : 'Email'} already verified` };
    }
    const code = generateOtp();
    await db.insert('otp_codes', {
      user_id: user.id, [channel]: target, code, purpose: `verify_${channel}`, expires_at: otpExpiry(10),
    });
    if (phone) await sendOtpSms(target, code, 'verification'); else await sendOtpEmail(target, code);
    return { success: true, message: 'Verification code sent' };
  });

  r.post('/auth/refresh', 'public', async (req) => {
    const body = v.body(req, { refresh_token: v.str() });
    return db.tx(async (t) => {
      // Lock the row so one refresh token cannot be used twice at once.
      const [token] = await t.find('refresh_tokens', 'WHERE token_hash = $1 AND is_revoked = false FOR UPDATE', [hashToken(body.refresh_token)]);
      if (!token || isExpired(token.expires_at)) throw unauthorized('Invalid or expired refresh token');
      await t.update('refresh_tokens', token, { is_revoked: true });
      const user = await t.get('users', token.user_id);
      if (!user) throw unauthorized('User not found');
      return startSession(t, user);
    });
  });

  r.post('/auth/verify-otp', 'public', async (req) => {
    const body = v.body(req, {
      phone: v.opt(v.str()), email: v.opt(v.email()), code: v.str(), purpose: v.def(v.str(), 'verify_phone'),
    });
    if (!body.phone && !body.email) throw invalid('Phone or email required');
    // Only the two verification purposes may be checked here; a password-reset or login code must go through its own route.
    if (body.purpose !== 'verify_phone' && body.purpose !== 'verify_email') throw invalid('Unknown code purpose');
    const column = body.phone ? 'phone' : 'email';
    guard(req, 'otp-ip', req.ip, 30, FIFTEEN_MIN);
    guard(req, 'otp-id', String(body[column]).toLowerCase().slice(0, 200), 5, FIFTEEN_MIN);
    const otp = await latestOtp(db, `purpose = $1 AND is_used = false AND ${column} = $2`, [body.purpose, body[column]]);
    if (!otp) throw invalid('OTP not found');
    if (isExpired(otp.expires_at)) throw invalid('OTP has expired');
    if (!safeEqual(otp.code, body.code)) {
      securityLog('otp_failed', req, { purpose: body.purpose });
      throw invalid('Incorrect OTP code');
    }
    await db.tx(async (t) => {
      await t.update('otp_codes', otp, { is_used: true });
      const user = otp.user_id ? await t.get('users', otp.user_id) : null;
      if (user) await t.update('users', user, body.phone ? { is_phone_verified: true } : { is_email_verified: true });
    });
    return { success: true, message: 'Verified successfully' };
  });

  r.post('/auth/forgot-password', 'public', async (req) => {
    const body = v.body(req, { identifier: v.str({ check: identifier }) });
    // Each request sends an SMS or an email that costs money, so one address or account cannot ask for many.
    guard(req, 'forgot-ip', req.ip, 10, FIFTEEN_MIN);
    guard(req, 'forgot-id', body.identifier.toLowerCase().slice(0, 200), 3, FIFTEEN_MIN);
    const user = await findByIdentifier(body.identifier.slice(0, 200));
    if (user) {
      const code = generateOtp();
      await db.insert('otp_codes', {
        user_id: user.id, phone: user.phone, email: user.email, code, purpose: 'reset_password', expires_at: otpExpiry(15),
      });
      if (user.phone) await sendOtpSms(user.phone, code, 'password reset');
      else if (user.email) await sendOtpEmail(user.email, code);
    }
    // Do not reveal whether the account exists.
    return { success: true, message: 'If an account exists, a reset code has been sent' };
  });

  r.post('/auth/reset-password', 'public', async (req) => {
    const body = v.body(req, { identifier: v.str(), code: v.str(), new_password: password });
    const ident = identifier(body.identifier).slice(0, 200);
    guard(req, 'reset-ip', req.ip, 20, FIFTEEN_MIN);
    guard(req, 'reset-id', ident.toLowerCase(), 5, FIFTEEN_MIN);
    // The code must belong to the account named in the request. (It used to be matched against
    // everyone's codes, so a guessed 6-digit number could reset somebody else's password.)
    const user = await findByIdentifier(ident);
    const otp = user && await latestOtp(db, "user_id = $1 AND purpose = 'reset_password' AND is_used = false", [user.id]);
    if (!otp || isExpired(otp.expires_at) || !safeEqual(otp.code, body.code)) {
      securityLog('reset_failed', req, { target: user && user.id });
      throw invalid('Invalid or expired reset code');
    }
    const hash = await hashPassword(body.new_password);
    await db.tx(async (t) => {
      await t.update('users', user, { password_hash: hash });
      await t.update('otp_codes', otp, { is_used: true });
      await revokeAllSessions(t, user.id);
    });
    return { success: true, message: 'Password updated successfully' };
  });

  // ── Profile ────────────────────────────────────────────────────────────────
  r.get('/auth/me', 'any', async (req) => userOut(req.user));

  r.patch('/auth/me', 'any', async (req) => {
    const updates = v.rawDict(req);
    const changes = {};
    for (const key of ['full_name', 'avatar_url', 'fcm_token']) if (key in updates) changes[key] = updates[key];
    if ('full_name' in changes) {
      const name = typeof changes.full_name === 'string' ? changes.full_name.trim() : '';
      if (!name || name.length > 120) throw invalid('full_name must be 1 to 120 characters');
      changes.full_name = name;
    }
    if ('avatar_url' in changes && changes.avatar_url !== null && changes.avatar_url !== '') {
      // Only a photo this system stored, or an https address: never a "javascript:" or "data:" link.
      const url = changes.avatar_url;
      if (typeof url !== 'string' || url.length > 2000 || !(/^https:\/\//i.test(url) || /^\/media\/[\w\-./]+$/.test(url))) {
        throw invalid('avatar_url must be an https address or an uploaded photo');
      }
    }
    if ('fcm_token' in changes && changes.fcm_token !== null && (typeof changes.fcm_token !== 'string' || changes.fcm_token.length > 4096)) {
      throw invalid('fcm_token is not valid');
    }
    return userOut(await db.update('users', req.user, changes));
  });

  r.get('/auth/addresses', 'any', async (req) => (
    await db.find('addresses', 'WHERE user_id = $1', [req.user.id])).map(addressOut));

  r.post('/auth/addresses', 'any', async (req) => {
    const body = v.body(req, {
      label: v.def(v.str(), 'Home'), full_name: v.str(), phone: v.str(), street: v.str(), area: v.str(),
      city: v.def(v.str(), 'Nairobi'), county: v.def(v.str(), 'Nairobi'),
      latitude: v.opt(v.float()), longitude: v.opt(v.float()),
      delivery_instructions: v.opt(v.str()), is_default: v.def(v.bool(), false),
    });
    return db.tx(async (t) => {
      if (body.is_default) {
        await t.q('UPDATE addresses SET is_default = false, updated_at = now() WHERE user_id = $1 AND is_default = true', [req.user.id]);
      }
      return addressOut(await t.insert('addresses', { user_id: req.user.id, ...body }));
    });
  }, { status: 201 });

  r.delete('/auth/addresses/:addressId', 'any', async (req) => {
    const [address] = await db.find('addresses', 'WHERE id = $1 AND user_id = $2', [req.params.addressId, req.user.id]);
    if (!address) throw notFound('Address');
    await db.remove('addresses', address.id);
  });

  r.post('/auth/me/change-password', 'any', async (req) => {
    const body = v.rawDict(req);
    const current = body.current_password;
    const next = body.new_password;
    if (!current || !next) throw invalid('current_password and new_password are required');
    if (String(next).length < 8) throw invalid('New password must be at least 8 characters');
    if ([...String(next)].length > MAX_PASSWORD) throw invalid(`New password must be at most ${MAX_PASSWORD} characters`);
    // Guessing the current password through this route is as good as guessing it at sign-in.
    guard(req, 'change-pw', req.user.id, 5, FIFTEEN_MIN);
    if (!req.user.password_hash) {
      throw invalid("This account signed up with Google and has no password set yet. Use 'Sign in with Google' to log in.");
    }
    if (!(await verifyPassword(String(current), req.user.password_hash))) throw unauthorized('Current password is incorrect');
    const hash = await hashPassword(String(next));
    await db.tx(async (t) => {
      await t.update('users', req.user, { password_hash: hash });
      await revokeAllSessions(t, req.user.id);
    });
    return { success: true, message: 'Password updated successfully' };
  });

  r.patch('/auth/me/contact', 'any', async (req) => {
    const body = v.rawDict(req);
    const changes = {};
    if (body.full_name) {
      const name = String(body.full_name).trim();
      if (!name || name.length > 120) throw invalid('full_name must be 1 to 120 characters');
      changes.full_name = name;
    }
    if (body.phone) {
      let phone = String(body.phone).replace(/\s+/g, '');
      if (phone.startsWith('0')) phone = `+254${phone.slice(1)}`;
      if (await db.one('SELECT id FROM users WHERE phone = $1 AND id <> $2', [phone, req.user.id])) {
        throw conflict('Phone number already in use');
      }
      changes.phone = phone;
    }
    if (body.email) {
      // Same rules as everywhere else: a real-looking address, compared without regard to capital letters.
      const email = String(body.email).trim();
      if (email.length > 254 || !/^[^\s@<>()[\]\\,;:"]+@([^\s@.]+\.)+[^\s@.]{2,}$/.test(email)) throw invalid('Invalid email address');
      if (await db.one('SELECT id FROM users WHERE lower(email) = $1 AND id <> $2', [email.toLowerCase(), req.user.id])) {
        throw conflict('Email already in use');
      }
      changes.email = email;
    }
    return userOut(await db.update('users', req.user, changes));
  });

  r.get('/auth/drivers', 'manager', async () => (
    await db.find('users', "WHERE role = 'DRIVER' AND status = 'ACTIVE' ORDER BY full_name", [])).map(userOut));

  // ── User management (administrator and director) ───────────────────────────
  r.get('/auth/users', 'director', async (req) => {
    const { search, role, page, limit } = v.query(req, {
      search: v.opt(v.str()), role: v.opt(v.str()),
      page: v.def(v.int({ ge: 1 }), 1), limit: v.def(v.int({ ge: 1, le: 200 }), 50),
    });
    const where = db.where();
    if (search) where.add('full_name ILIKE ? OR phone ILIKE ? OR email ILIKE ?', `%${search}%`, `%${search}%`, `%${search}%`);
    if (role) where.add('role = ?', role.toUpperCase());
    const { total } = await db.one(`SELECT count(*) AS total FROM users ${where}`, where.params);
    const users = await db.find('users', `${where} ORDER BY created_at DESC OFFSET ${(page - 1) * limit} LIMIT ${limit}`, where.params);
    return {
      items: users.map(userAdminOut),
      total,
      page,
      limit,
      manageable_ids: users.filter((u) => canManage(req.user, u)).map((u) => u.id),
    };
  });

  r.patch('/auth/users/:userId', 'admin', async (req) => {
    const body = v.body(req, { role: v.str() });
    const { userId } = req.params;
    if (userId === req.user.id) throw invalid('You cannot change your own role');
    const target = await db.get('users', userId);
    if (!target) throw notFound('User');
    const known = ['customer', 'branch_manager', 'inventory_manager', 'driver', ...STAFF];
    if (!known.includes(body.role)) throw invalid(`Invalid role: '${body.role}'`);
    if (!STAFF.includes(body.role)) {
      throw invalid('Printex only has three roles now: administrator, director, and secretary.');
    }
    return userAdminOut(await db.update('users', target, { role: body.role }));
  });

  r.patch('/auth/users/:userId/profile', 'director', async (req) => {
    const body = v.body(req, {
      full_name: v.opt(v.str({
        check: (s) => {
          if (!s.trim()) throw new v.ValueError('Full name cannot be blank');
          return s.trim();
        },
      })),
      phone: v.opt(v.str({ check: (s) => (s === '' ? null : normalisePhone(s)) })),
      email: v.opt(v.email()),
    });
    const target = await managedUser(req.params.userId, req.user);
    const changes = {};
    if (body.phone !== null && body.phone !== target.phone) {
      if (await db.one('SELECT id FROM users WHERE phone = $1 AND id <> $2', [body.phone, target.id])) {
        throw conflict('Another account already uses this phone number');
      }
      changes.phone = body.phone;
      changes.is_phone_verified = true;
    }
    if (body.email !== null && body.email !== target.email) {
      if (await db.one('SELECT id FROM users WHERE lower(email) = $1 AND id <> $2', [body.email.toLowerCase(), target.id])) {
        throw conflict('Another account already uses this email address');
      }
      changes.email = body.email;
      changes.is_email_verified = true;
    }
    if (body.full_name !== null) changes.full_name = body.full_name;
    const merged = { ...target, ...changes };
    if (!merged.phone && !merged.email) {
      throw invalid('An account needs a phone number or an email address to sign in with');
    }
    return userAdminOut(await db.update('users', target, changes));
  });

  r.patch('/auth/users/:userId/status', 'director', async (req) => {
    const body = v.body(req, {
      status: v.str({
        check: (s) => {
          if (!['active', 'inactive', 'suspended'].includes(s.toLowerCase())) {
            throw new v.ValueError('Status must be one of: active, inactive, suspended');
          }
          return s.toLowerCase();
        },
      }),
    });
    const target = await managedUser(req.params.userId, req.user);
    return db.tx(async (t) => {
      const updated = await t.update('users', target, { status: body.status });
      if (body.status !== 'active') await revokeAllSessions(t, target.id);
      return userAdminOut(updated);
    });
  });

  r.post('/auth/users/:userId/reset-password', 'director', async (req) => {
    const body = v.body(req, { new_password: password });
    const target = await managedUser(req.params.userId, req.user);
    const hash = await hashPassword(body.new_password);
    await db.tx(async (t) => {
      await t.update('users', target, { password_hash: hash });
      await revokeAllSessions(t, target.id);
    });
    return {
      success: true,
      message: `Password reset for ${target.full_name}. Share it with them directly — they can change it from Settings.`,
    };
  });

  // Personal rows are deleted; business records move to whoever did the deleting.
  r.delete('/auth/users/:userId', 'director', async (req) => {
    const target = await managedUser(req.params.userId, req.user);
    if (target.role === 'super_admin') {
      const { n } = await db.one("SELECT count(*) AS n FROM users WHERE role = 'SUPER_ADMIN' AND id <> $1", [target.id]);
      if (!n) throw invalid('This is the only administrator account — deleting it would lock everyone out of Printex permanently.');
    }
    await db.tx(async (t) => {
      for (const table of ['addresses', 'refresh_tokens', 'otp_codes', 'favorites', 'product_ratings', 'wallets', 'loyalty_accounts']) {
        await t.q(`DELETE FROM ${table} WHERE user_id = $1`, [target.id]);
      }
      for (const [table, col] of [['orders', 'user_id'], ['proforma_invoices', 'created_by_id']]) {
        await t.q(`UPDATE ${table} SET ${col} = $1 WHERE ${col} = $2`, [req.user.id, target.id]);
      }
      for (const [table, col] of [['branches', 'manager_id'], ['customers', 'user_id'], ['deliveries', 'driver_id'],
        ['expenses', 'created_by_id'], ['purchases', 'created_by_id'], ['stock_movements', 'user_id'], ['users', 'created_by_id']]) {
        await t.q(`UPDATE ${table} SET ${col} = NULL WHERE ${col} = $1`, [target.id]);
      }
      await t.remove('users', target.id);
    });
    return {
      success: true,
      message: `${target.full_name} has been deleted. Any invoices, orders or purchases they raised were reassigned to you.`,
    };
  });

  // ── Staff accounts ─────────────────────────────────────────────────────────
  r.post('/auth/staff/directors', 'admin', async (req) => createStaff(staffCreate(req), 'director', req.user), { status: 201 });

  r.get('/auth/staff/directors', 'admin', async () => (
    await db.find('users', "WHERE role = 'DIRECTOR' ORDER BY full_name", [])).map(userAdminOut));

  r.post('/auth/staff/secretaries', 'director', async (req) => createStaff(staffCreate(req), 'secretary', req.user), { status: 201 });

  r.get('/auth/staff/secretaries', 'director', async (req) => {
    const own = req.user.role === 'director';
    const rows = await db.find('users', `WHERE role = 'SECRETARY' ${own ? 'AND created_by_id = $1' : ''} ORDER BY full_name`,
      own ? [req.user.id] : []);
    return rows.map(userAdminOut);
  });
};
