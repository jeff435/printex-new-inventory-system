'use strict';
// Sends the same requests to the Python API (:8100) and the Node API (:8101)
// and reports every difference. Run it through test/run.sh, which prepares both.
//   bash test/run.sh [suite ...]
const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');

const SIDES = { py: 'http://127.0.0.1:8100', node: 'http://127.0.0.1:8101' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d+)?(Z|\+00:00)?$/;
const started = Date.now() - 60000;

const sql = (database, query) => execFileSync('docker',
  ['exec', '-i', 'printex-db', 'psql', '-U', 'postgres', '-d', database, '-tA', '-F', '|', '-c', query]).toString().trim();

// One connection per request. (fetch reuses them, and trips over ones a server
// closed while the runner was busy with a database query.)
async function send(url, method, headers, body) {
  let payload = body;
  const all = { ...headers };
  if (body !== undefined && typeof body !== 'string') { // a FormData upload
    const encoded = new Response(body);
    all['Content-Type'] = encoded.headers.get('content-type');
    payload = Buffer.from(await encoded.arrayBuffer());
  }
  if (payload !== undefined) all['Content-Length'] = Buffer.byteLength(payload);
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: all, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buffer: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(payload);
  });
}

// Tokens signed by the Python app itself, so both sides must accept them.
function tokens() {
  const script = `
import asyncio, json
from sqlalchemy import select
from app.database import AsyncSessionLocal
from app.auth.models import User, UserRole
import app.main
from app.core.security import create_access_token
async def main():
    out = {}
    async with AsyncSessionLocal() as s:
        for role in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.SECRETARY):
            u = (await s.execute(select(User).where(User.role == role).order_by(User.created_at))).scalars().first()
            if u: out[role.value] = {"token": create_access_token(u.id, u.role.value), "id": u.id}
    print("@@" + json.dumps(out))
asyncio.run(main())
`;
  const out = execFileSync('docker', ['exec', '-i', '-e', 'PYTHONPATH=/app', '-w', '/app', 'printex-parity-py', 'python', '-'],
    { input: script, stdio: ['pipe', 'pipe', 'ignore'] }).toString();
  return JSON.parse(out.slice(out.indexOf('@@') + 2));
}

// Make ids, tokens and "just now" times comparable between the two sides.
function normalise(value, ids, key = '') {
  if (Array.isArray(value)) return value.map((x) => normalise(x, ids, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, normalise(value[k], ids, k)]));
  }
  if (typeof value !== 'string') return value;
  if (key === 'access_token' || key === 'refresh_token') return value ? '<token>' : value;
  if (key === 'entry_id' && !ids.known.has(value)) return '<entry>'; // payroll lines are made new on each side
  if (UUID.test(value)) {
    if (!ids.known.has(value)) return value; // present in the copied data: must be equal
    return ids.known.get(value);
  }
  const m = STAMP.exec(value);
  if (m) {
    const t = Date.parse(`${m[1]}Z`);
    if (t >= started && t <= Date.now() + 40 * 86400000) return '<now>';
    return `${m[1]}${m[2] || ''}Z`;
  }
  return value.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (u) => ids.known.get(u) || u);
}

function differences(a, b, at = '$', out = []) {
  if (out.length >= 6) return out;
  if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || (a === null) !== (b === null)) {
    out.push(`${at}: py=${JSON.stringify(a)?.slice(0, 140)} node=${JSON.stringify(b)?.slice(0, 140)}`);
  } else if (a && typeof a === 'object') {
    if (Array.isArray(a) && a.length !== b.length) out.push(`${at}: py has ${a.length} items, node has ${b.length}`);
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      differences(a[k], b[k], Array.isArray(a) ? `${at}[${k}]` : `${at}.${k}`, out);
    }
  } else if (a !== b) {
    out.push(`${at}: py=${JSON.stringify(a)?.slice(0, 140)} node=${JSON.stringify(b)?.slice(0, 140)}`);
  }
  return out;
}

function makeRunner(users) {
  const vars = { py: {}, node: {} };
  const ids = { py: { known: new Map() }, node: { known: new Map() } };
  const stats = { passed: 0, failed: 0 };
  const fill = (side, x) => {
    if (typeof x === 'string') return x.replace(/\{(\w+)\}/g, (m, k) => (k in vars[side] ? vars[side][k] : m));
    if (Array.isArray(x)) return x.map((i) => fill(side, i));
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, fill(side, v)]));
    return x;
  };
  async function call(side, as, method, url, opts) {
    const headers = { ...(opts.headers || {}) };
    if (as && as !== 'anon') headers.Authorization = `Bearer ${vars[side][`token_${as}`] || users[as].token}`;
    let body;
    if (opts.form) body = opts.form();
    else if (opts.raw !== undefined) { body = opts.raw; headers['Content-Type'] = 'application/json'; } else if (opts.body !== undefined) {
      body = JSON.stringify(fill(side, opts.body));
      headers['Content-Type'] = 'application/json';
    }
    const res = await send(SIDES[side] + fill(side, url), method, headers, body);
    const type = (res.headers['content-type'] || '').split(';')[0];
    const { buffer } = res;
    let data = buffer;
    if (type === 'application/json') data = JSON.parse(buffer.toString('utf8') || 'null');
    else if (type.startsWith('text/')) data = buffer.toString('utf8');
    return { status: res.status, type, data, buffer, disposition: res.headers['content-disposition'] || null };
  }
  // step('director', 'POST', '/api/v1/brands', { body, save: { brand: 'id' }, name, ignore: [] })
  async function step(as, method, url, opts = {}) {
    const label = `${as.padEnd(11)} ${method.padEnd(6)} ${url}${opts.name ? `  (${opts.name})` : ''}`;
    const [py, node] = [await call('py', as, method, url, opts), await call('node', as, method, url, opts)];
    for (const [side, res] of [['py', py], ['node', node]]) {
      for (const [name, at] of Object.entries(opts.save || {})) {
        const value = at.split('.').reduce((o, k) => (o ? o[k] : o), res.data);
        vars[side][name] = value;
        if (UUID.test(value) && !(opts.existing)) ids[side].known.set(value, `<${name}>`);
      }
    }
    const problems = [];
    if (py.status !== node.status && !opts.compare) problems.push(`status py=${py.status} node=${node.status}`);
    if (opts.compare) problems.push(...(await opts.compare(py, node)));
    else if (py.status === 204 && node.status === 204) { /* no body to compare */ } else if (py.type !== node.type) problems.push(`type py=${py.type} node=${node.type}`);
    else if (py.type === 'application/json') {
      const drop = (d) => {
        const copy = JSON.parse(JSON.stringify(d));
        for (const at of opts.ignore || []) {
          const keys = at.split('.');
          const walk = (o, i) => {
            if (!o || typeof o !== 'object') return;
            if (keys[i] === '*') Object.values(o).forEach((x) => walk(x, i + 1));
            else if (i === keys.length - 1) delete o[keys[i]];
            else walk(o[keys[i]], i + 1);
          };
          walk(copy, 0);
        }
        // For lists the database returns in no fixed order (sorted by a random id).
        if (opts.sortBy && Array.isArray(copy)) {
          const key = (o) => String(opts.sortBy.split('.').reduce((v, k) => (v ? v[k] : v), o));
          copy.sort((a, b) => key(a).localeCompare(key(b)));
        }
        return copy;
      };
      problems.push(...differences(normalise(drop(py.data), ids.py), normalise(drop(node.data), ids.node)));
    } else if (!py.buffer.equals(node.buffer)) problems.push('body differs');
    if (problems.length) {
      stats.failed += 1;
      console.log(`DIFF ${label}\n     ${problems.join('\n     ')}`);
      if (py.status !== node.status) {
        console.log(`     py:   ${JSON.stringify(py.data).slice(0, 220)}\n     node: ${JSON.stringify(node.data).slice(0, 220)}`);
      }
    } else {
      stats.passed += 1;
      if (process.env.VERBOSE) console.log(`ok   ${label} -> ${py.status}`);
    }
    return { py, node };
  }
  // A value that differs between the two copies (such as a new row's id).
  const set = (name, py, node) => {
    for (const [side, value] of [['py', py], ['node', node]]) {
      vars[side][name] = value;
      if (UUID.test(value)) ids[side].known.set(value, `<${name}>`);
    }
  };
  return { step, set, vars, ids, stats, sql, users };
}

(async () => {
  const wanted = process.argv.slice(2);
  const dir = path.join(__dirname, 'suites');
  const names = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3))
    .filter((n) => !wanted.length || wanted.includes(n));
  const users = tokens();
  let failed = 0;
  for (const name of names) {
    const t = makeRunner(users);
    await require(path.join(dir, name))(t);
    console.log(`${name}: ${t.stats.passed} same, ${t.stats.failed} different`);
    failed += t.stats.failed;
  }
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
