'use strict';
const crypto = require('crypto');
const pg = require('pg');
const settings = require('./config');
const MODELS = require('./models');

// ── Column types ─────────────────────────────────────────────────────────────
// Timestamps stay as text so microseconds survive, normalised to UTC in the
// form Python prints: 2026-12-10T13:31:03.123456+00:00
function parseTimestamp(text) {
  const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.(\d+))?(?:([+-])(\d\d)(?::(\d\d))?(?::\d\d)?)?$/.exec(text);
  if (!m) return text;
  const [, date, time, frac, sign, hh, mm] = m;
  let head = `${date}T${time}`;
  if (sign) {
    const offset = (sign === '-' ? -1 : 1) * (Number(hh) * 60 + Number(mm || 0));
    if (offset) head = new Date(Date.parse(`${head}Z`) - offset * 60000).toISOString().slice(0, 19);
  }
  const micro = frac && Number(frac) ? `.${frac.padEnd(6, '0')}` : '';
  return `${head}${micro}${sign ? '+00:00' : ''}`;
}
pg.types.setTypeParser(1184, parseTimestamp); // timestamptz
pg.types.setTypeParser(1114, parseTimestamp); // timestamp
pg.types.setTypeParser(1082, (v) => v); // date: keep "YYYY-MM-DD"
pg.types.setTypeParser(20, Number); // bigint (counts and sums)
// numeric (1700) stays as text; convert where used.

// ── Connection ───────────────────────────────────────────────────────────────
// Accepts the Python URL (postgresql+asyncpg://...), including passwords with
// unescaped characters such as "@" or "#".
function parseDatabaseUrl(url) {
  const m = /^postgres(?:ql)?(?:\+\w+)?:\/\/(.*)$/.exec(url || '');
  if (!m) throw new Error('DATABASE_URL is missing or is not a postgresql:// address');
  const at = m[1].lastIndexOf('@');
  const auth = at >= 0 ? m[1].slice(0, at) : '';
  const rest = at >= 0 ? m[1].slice(at + 1) : m[1];
  const [location, queryString = ''] = rest.split('?');
  const slash = location.indexOf('/');
  const hostPort = slash >= 0 ? location.slice(0, slash) : location;
  const database = slash >= 0 ? location.slice(slash + 1) : 'postgres';
  const colon = auth.indexOf(':');
  const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  const portAt = hostPort.lastIndexOf(':');
  const hasPort = portAt > hostPort.lastIndexOf(']');
  return {
    user: decode(colon >= 0 ? auth.slice(0, colon) : auth),
    password: decode(colon >= 0 ? auth.slice(colon + 1) : ''),
    host: (hasPort ? hostPort.slice(0, portAt) : hostPort).replace(/^\[|\]$/g, ''),
    port: hasPort ? Number(hostPort.slice(portAt + 1)) : 5432,
    database: decode(database),
    sslmode: new URLSearchParams(queryString).get('sslmode') || new URLSearchParams(queryString).get('ssl'),
  };
}

let pool = null;
function getPool() {
  if (pool) return pool;
  const { sslmode, ...conn } = parseDatabaseUrl(settings.DATABASE_URL);
  const mode = settings.DB_SSL || sslmode || '';
  const local = /^(localhost|127\.|::1$|db$|host\.docker\.internal$)/.test(conn.host);
  const ssl = mode === 'disable' || (!mode && local) ? false : { rejectUnauthorized: false };
  pool = new pg.Pool({
    ...conn, ssl, max: settings.DB_POOL_SIZE,
    idleTimeoutMillis: 300000, connectionTimeoutMillis: 15000, keepAlive: true,
  });
  // A dropped idle connection must not crash the process.
  pool.on('error', (e) => console.error('Idle database connection error:', e.message));
  return pool;
}

// ── Helpers ──────────────────────────────────────────────────────────────────
const model = (table) => {
  if (!MODELS[table]) throw new Error(`No model for table ${table}`);
  return MODELS[table];
};
function toColumn(m, column, value) {
  if (value === null || value === undefined) return null;
  if (m.enums && m.enums.includes(column)) return String(value).toUpperCase();
  if (m.json && m.json.includes(column)) return JSON.stringify(value);
  return value;
}
// Enum names come back upper-case; the API uses the lower-case value.
function fromRow(m, row) {
  if (!row) return null;
  for (const c of m.enums || []) if (typeof row[c] === 'string') row[c] = row[c].toLowerCase();
  return row;
}
const ident = (s) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`Bad identifier ${s}`);
  return `"${s}"`;
};

function api(runner) {
  const q = async (sql, params) => (await runner.query(sql, params)).rows;
  const one = async (sql, params) => (await q(sql, params))[0] || null;

  // SELECT * FROM table WHERE id = ... (like SQLAlchemy's db.get)
  const get = async (table, id) => {
    const m = model(table);
    return fromRow(m, await one(`SELECT * FROM ${ident(table)} WHERE id = $1`, [id]));
  };
  const find = async (table, where, params) => {
    const m = model(table);
    return (await q(`SELECT * FROM ${ident(table)} ${where}`, params)).map((r) => fromRow(m, r));
  };

  const insert = async (table, values) => {
    const m = model(table);
    const row = { ...(m.noId ? {} : { id: crypto.randomUUID() }) };
    Object.assign(row, JSON.parse(JSON.stringify(m.defaults || {})));
    // A column given as undefined/null keeps its default, as SQLAlchemy does.
    for (const [k, v] of Object.entries(values)) if (v !== undefined && !(v === null && k in row)) row[k] = v;
    const cols = Object.keys(row);
    const sql = `INSERT INTO ${ident(table)} (${cols.map(ident).join(', ')}) `
      + `VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`;
    return fromRow(m, await one(sql, cols.map((c) => toColumn(m, c, row[c]))));
  };

  // Writes only the columns that differ from `current`, and bumps updated_at
  // when something did (what SQLAlchemy does on commit). Returns the new row.
  const update = async (table, current, changes) => {
    const m = model(table);
    const same = (c, v) => {
      const old = current[c];
      if (v === null || v === undefined) return old === null || old === undefined;
      if (old === null || old === undefined) return false;
      if (m.json && m.json.includes(c)) return JSON.stringify(old) === JSON.stringify(v);
      if (typeof old === 'string' && typeof v === 'number') return Number(old) === v;
      return old === v;
    };
    const cols = Object.keys(changes).filter((c) => changes[c] !== undefined && !same(c, changes[c]));
    if (!cols.length) return current;
    const sets = cols.map((c, i) => `${ident(c)} = $${i + 1}`);
    if ('updated_at' in current && !cols.includes('updated_at')) sets.push('updated_at = now()');
    const key = m.key || 'id';
    const row = await one(
      `UPDATE ${ident(table)} SET ${sets.join(', ')} WHERE ${ident(key)} = $${cols.length + 1} RETURNING *`,
      [...cols.map((c) => toColumn(m, c, changes[c])), current[key]],
    );
    return Object.assign(current, fromRow(m, row));
  };

  const remove = (table, id) => q(`DELETE FROM ${ident(table)} WHERE id = $1`, [id]);

  return { q, one, get, find, insert, update, remove };
}

const db = api({ query: (sql, params) => getPool().query(sql, params) });

// Run `fn` inside a transaction; everything rolls back if it throws.
db.tx = async (fn) => {
  const client = await getPool().connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await fn(api(client));
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => { broken = true; });
    throw e;
  } finally {
    client.release(broken);
  }
};

db.pool = getPool;
db.end = async () => { if (pool) await pool.end(); pool = null; };
db.parseDatabaseUrl = parseDatabaseUrl;
db.parseTimestamp = parseTimestamp;

// A WHERE-clause builder: add('p.name ILIKE ?', value) numbers the placeholders.
db.where = () => {
  const parts = [];
  const params = [];
  return {
    params,
    add(sql, ...values) {
      let i = 0;
      parts.push(sql.replace(/\?/g, () => { params.push(values[i]); i += 1; return `$${params.length}`; }));
      return this;
    },
    param(value) { params.push(value); return `$${params.length}`; },
    toString() { return parts.length ? `WHERE ${parts.map((p) => `(${p})`).join(' AND ')}` : ''; },
  };
};

module.exports = db;
