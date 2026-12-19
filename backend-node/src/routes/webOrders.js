'use strict';
// Orders placed on the public Printex Sales website, and the staff view of them
// (port of backend/app/public_catalogue/orders.py).
//   POST  /public/orders       anyone - the website's checkout; no prices involved
//   GET   /web-orders          staff
//   PATCH /web-orders/:id      staff
// The public endpoint is the only write open to the internet, so it is strict: every
// field is length-limited, parts are looked up by slug on the server, a hidden
// "website" field catches simple bots, and one phone / email may place only a handful
// of orders an hour.
const crypto = require('crypto');
const db = require('../db');
const v = require('../validate');
const settings = require('../config');
const { notFound, invalid, AppError } = require('../errors');
const { sendEmail } = require('../notifications');

const MAX_QTY = 9999;
const PER_HOUR = 6;
const STATUSES = ['new', 'created', 'packaging', 'dispatched', 'delivered', 'cancelled', 'contacted', 'quoted', 'closed'];
const SETTABLE = ['new', 'created', 'packaging', 'dispatched', 'delivered', 'cancelled'];
const iso = (d) => (d ? new Date(d).toISOString() : null);
const PHONE_OK = /^[0-9+\-()\s]{7,30}$/;
const EMAIL_OK = /^[^@\s]{1,100}@[^@\s]{1,100}\.[^@\s]{2,}$/;
const UUID_OK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const clean = (x) => {
  const s = String(x == null ? '' : x).replace(/\s+/g, ' ').trim();
  return s || null;
};

function reference() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let tail = '';
  for (let i = 0; i < 4; i += 1) tail += alphabet[crypto.randomInt(alphabet.length)];
  const d = new Date();
  const yymmdd = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `WEB-${yymmdd}-${tail}`;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' }[c]));

function receiptHtml(r, heading) {
  const rows = r.items.map((i) => `<tr><td style="padding:6px 8px;border-bottom:1px solid #eee">${esc(i.name)}`
    + `${i.part_number ? `<br><span style="color:#888;font-size:12px">${esc(i.part_number)}</span>` : ''}</td>`
    + `<td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">${i.quantity}</td></tr>`).join('');
  const extra = [['Name', r.customer_name], ['Phone', r.phone], ['Email', r.email], ['Company', r.company],
    ['Delivery', r.delivery], ['Notes', r.notes]]
    .filter(([, val]) => val).map(([l, val]) => `<p style="margin:4px 0"><strong>${l}:</strong> ${esc(val)}</p>`).join('');
  return '<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px">'
    + `<h2 style="color:#ff3d00;margin:0 0 4px">${esc(heading)}</h2>`
    + `<p style="margin:0 0 16px;color:#555">Order reference <strong>${esc(r.reference)}</strong></p>${extra}`
    + '<table style="width:100%;border-collapse:collapse;margin-top:16px;font-size:14px">'
    + '<tr><th style="text-align:left;padding:6px 8px;border-bottom:2px solid #222">Part</th>'
    + '<th style="text-align:right;padding:6px 8px;border-bottom:2px solid #222">Qty</th></tr>'
    + `${rows}</table>`
    + '<p style="color:#888;font-size:12px;margin-top:20px">This is an order request, not an invoice. '
    + 'Printex Engineers will confirm availability and send a priced proforma invoice.</p></div>';
}

// Never throws: the order is already saved and a mail hiccup must not fail it.
async function notify(r) {
  try {
    if (settings.ORDER_NOTIFY_EMAIL) {
      await sendEmail(settings.ORDER_NOTIFY_EMAIL, `New website order ${r.reference}`, receiptHtml(r, 'New website order'));
    }
    if (r.email) await sendEmail(r.email, `Your Printex order ${r.reference}`, receiptHtml(r, 'We have received your order'));
  } catch (err) {
    console.log(`[web-orders] email failed for ${r.reference}: ${err && err.name}`);
  }
}

const shape = (row) => ({
  id: String(row.id), reference: row.reference, status: row.status,
  created_at: new Date(row.created_at).toISOString(), customer_name: row.customer_name,
  phone: row.phone, email: row.email, company: row.company, delivery: row.delivery, notes: row.notes,
  delivery_method: row.delivery_method || 'pickup', claimed_by: row.claimed_by || null,
  rider_name: row.rider_name || null, rider_phone: row.rider_phone || null, rider_note: row.rider_note || null,
  dispatched_at: iso(row.dispatched_at), delivered_at: iso(row.delivered_at),
  items: (Array.isArray(row.items) ? row.items : []).map((i) => ({
    name: i.name || '', part_number: i.part_number || null, quantity: Number(i.quantity) || 1,
  })),
});

module.exports = (r) => {
  r.post('/public/orders', 'public', async (req) => {
    const body = v.body(req, {
      customer_name: v.str({ minLength: 2, maxLength: 120 }),
      phone: v.str({ minLength: 7, maxLength: 30 }),
      email: v.opt(v.str({ maxLength: 200 })),
      company: v.opt(v.str({ maxLength: 160 })),
      delivery: v.opt(v.str({ maxLength: 300 })),
      notes: v.opt(v.str({ maxLength: 1000 })),
      website: v.opt(v.str({ maxLength: 200 })),
      delivery_method: v.def(v.literal(['pickup', 'bike']), 'pickup'),
      items: v.list(v.object({ slug: v.str({ minLength: 1, maxLength: 200 }), quantity: v.def(v.int({ ge: 1, le: MAX_QTY }), 1) }),
        { minLength: 1, maxLength: 40 }),
    });
    if (body.website) throw new AppError(400, 'Could not place the order.', 'REJECTED');

    const name = clean(body.customer_name);
    const phone = clean(body.phone);
    const email = clean(body.email);
    if (!name || name.length < 2) throw invalid('Please enter your name.');
    if (!phone || !PHONE_OK.test(phone)) throw invalid('Enter a phone number we can call, for example 0712 345 678.');
    if (email && !EMAIL_OK.test(email)) throw invalid('That email address does not look right. Check it, or leave it blank.');

    const recent = await db.one(
      `SELECT count(*)::int AS n FROM web_orders WHERE created_at > now() - interval '1 hour'
         AND (phone = $1 OR ($2::text IS NOT NULL AND lower(email) = lower($2::text)))`, [phone, email]);
    if (recent.n >= PER_HOUR) {
      throw new AppError(429, 'You have placed several orders in the last hour. Please call us if you need to add more.', 'RATE_LIMITED');
    }

    const wanted = new Map();
    for (const line of body.items) {
      const slug = line.slug.trim();
      wanted.set(slug, Math.min(MAX_QTY, (wanted.get(slug) || 0) + line.quantity));
    }
    const products = await db.q("SELECT slug, name, part_number FROM products WHERE slug = ANY($1) AND status = 'ACTIVE'", [[...wanted.keys()]]);
    if (!products.length) throw invalid('None of those parts are available any more. Refresh the page and try again.');
    const items = products.map((p) => ({ slug: p.slug, name: p.name, part_number: p.part_number, quantity: wanted.get(p.slug) }));

    let row = null;
    let ref = '';
    for (let attempt = 0; attempt < 5 && !row; attempt += 1) {
      ref = reference();
      try {
        row = await db.one(
          `INSERT INTO web_orders (reference, customer_name, phone, email, company, delivery, notes, items, delivery_method)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9) RETURNING created_at`,
          [ref, name, phone, email, clean(body.company), clean(body.delivery), clean(body.notes), JSON.stringify(items), body.delivery_method]);
      } catch (err) {
        if (!err || err.code !== '23505') throw err; // only a reference clash is retried
      }
    }
    if (!row) throw new AppError(503, 'We could not save your order just now. Please try again.', 'TRY_AGAIN');

    const receipt = {
      reference: ref, created_at: new Date(row.created_at).toISOString(), customer_name: name, phone, email,
      company: clean(body.company), delivery: clean(body.delivery), notes: clean(body.notes),
      items: items.map((i) => ({ name: i.name, part_number: i.part_number, quantity: i.quantity })),
    };
    notify(receipt);
    return receipt;
  }, { status: 201 });

  // Where is my order? Needs the reference AND the phone used; a mismatch looks like "not found".
  r.post('/public/orders/track', 'public', async (req) => {
    const body = v.body(req, { reference: v.str({ minLength: 6, maxLength: 30 }), phone: v.str({ minLength: 7, maxLength: 30 }) });
    const tail = (s) => String(s || '').replace(/\D/g, '').slice(-9);
    const ref = body.reference.replace(/\s+/g, '').toUpperCase();
    const rows = await db.q('SELECT reference, status, created_at, updated_at, items, phone, delivery_method, claimed_by, rider_name, rider_phone FROM web_orders WHERE reference = $1', [ref]);
    const row = rows[0];
    if (!row || tail(body.phone).length < 7 || tail(row.phone) !== tail(body.phone)) throw notFound('Order');
    return {
      reference: row.reference, status: row.status, delivery_method: row.delivery_method || 'pickup',
      claimed_by: row.claimed_by || null, rider_name: row.rider_name || null, rider_phone: row.rider_phone || null,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at || row.created_at).toISOString(),
      items: (Array.isArray(row.items) ? row.items : []).map((i) => ({ name: i.name || '', part_number: i.part_number || null, quantity: Number(i.quantity) || 1 })),
    };
  });

  r.get('/web-orders', 'staff', async (req) => {
    const q = v.query(req, { status: v.opt(v.str({ maxLength: 20 })), limit: v.def(v.int({ ge: 1, le: 300 }), 100) });
    if (q.status && !STATUSES.includes(q.status)) throw invalid('Unknown status.');
    const rows = q.status
      ? await db.q('SELECT * FROM web_orders WHERE status = $1 ORDER BY created_at DESC LIMIT $2', [q.status, q.limit])
      : await db.q('SELECT * FROM web_orders ORDER BY created_at DESC LIMIT $1', [q.limit]);
    return rows.map(shape);
  });

  // Orders still waiting for someone to tap "Create order": the admin screens poll this.
  r.get('/web-orders/summary', 'staff', async () => {
    const rows = await db.q("SELECT id, reference, customer_name, delivery_method, created_at FROM web_orders WHERE status = 'new' ORDER BY created_at DESC LIMIT 5");
    const total = await db.one("SELECT count(*)::int AS n FROM web_orders WHERE status = 'new'");
    return {
      new: total.n,
      latest_at: rows.length ? iso(rows[0].created_at) : null,
      orders: rows.map((o) => ({ id: String(o.id), reference: o.reference, customer_name: o.customer_name, delivery_method: o.delivery_method || 'pickup', created_at: iso(o.created_at) })),
    };
  });

  // "Create order" claims a new order for whoever tapped it; if someone got there first they see that name.
  r.patch('/web-orders/:id', 'staff', async (req) => {
    const body = v.body(req, {
      status: v.opt(v.literal(SETTABLE)), delivery_method: v.opt(v.literal(['pickup', 'bike'])),
      rider_name: v.opt(v.str({ maxLength: 120 })), rider_phone: v.opt(v.str({ maxLength: 30 })), rider_note: v.opt(v.str({ maxLength: 500 })),
    });
    if (!UUID_OK.test(req.params.id)) throw notFound('Order');
    const who = String((req.user && req.user.full_name) || 'Staff').slice(0, 120);
    let row;
    if (body.status === 'created') {
      row = await db.one("UPDATE web_orders SET status = 'created', claimed_by = $1, updated_at = now() WHERE id = $2 AND status = 'new' RETURNING *", [who, req.params.id]);
      if (!row) row = await db.one('SELECT * FROM web_orders WHERE id = $1', [req.params.id]);
    } else {
      const sets = ['updated_at = now()'];
      const params = [req.params.id];
      const add = (sql, value) => { params.push(value); sets.push(sql.replace('?', `$${params.length}`)); };
      if (body.status) {
        add('status = ?', body.status);
        if (body.status === 'dispatched') sets.push('dispatched_at = now()');
        if (body.status === 'delivered') sets.push('delivered_at = now()');
      }
      for (const column of ['delivery_method', 'rider_name', 'rider_phone', 'rider_note']) {
        if (body[column] !== null && body[column] !== undefined) add(`${column} = ?`, column === 'delivery_method' ? body[column] : clean(body[column]));
      }
      row = await db.one(`UPDATE web_orders SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
    }
    if (!row) throw notFound('Order');
    return shape(row);
  });

  // ── Visitor analytics for the Sales website ─────────────────────────────────────────────────────
  const KINDS = ['view', 'part', 'search', 'scan', 'add'];
  r.post('/public/events', 'public', async (req) => {
    const body = v.body(req, {
      kind: v.literal(KINDS), path: v.opt(v.str({ maxLength: 200 })), term: v.opt(v.str({ maxLength: 100 })),
      slug: v.opt(v.str({ maxLength: 200 })), results: v.opt(v.int({ ge: 0, le: 100000 })),
    });
    try { // failing to record must never break the website
      await db.q('INSERT INTO site_events (kind, path, term, slug, results) VALUES ($1, $2, $3, $4, $5)',
        [body.kind, clean(body.path), (clean(body.term) || '').toLowerCase() || null, clean(body.slug), body.results]);
    } catch (e) { /* ignored on purpose */ }
    return { ok: true };
  }, { status: 201 });

  r.get('/web-orders/analytics', 'staff', async (req) => {
    const q = v.query(req, { days: v.def(v.int({ ge: 7, le: 90 }), 14) });
    const days = q.days;
    const since = 'now() - make_interval(days => $1)';
    const ev = await db.q(`SELECT to_char((created_at AT TIME ZONE 'Africa/Nairobi')::date, 'YYYY-MM-DD') AS d,
        count(*) FILTER (WHERE kind = 'view')::int AS views, count(*) FILTER (WHERE kind = 'search')::int AS searches
      FROM site_events WHERE created_at >= ${since} GROUP BY 1`, [days]);
    const od = await db.q(`SELECT to_char((created_at AT TIME ZONE 'Africa/Nairobi')::date, 'YYYY-MM-DD') AS d, count(*)::int AS n
      FROM web_orders WHERE created_at >= ${since} GROUP BY 1`, [days]);
    const evBy = new Map(ev.map((x) => [x.d, x]));
    const odBy = new Map(od.map((x) => [x.d, x.n]));
    // today in Nairobi (UTC+3, no daylight saving)
    const nairobiNow = new Date(Date.now() + 3 * 3600 * 1000);
    const daily = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(nairobiNow.getUTCFullYear(), nairobiNow.getUTCMonth(), nairobiNow.getUTCDate() - i)).toISOString().slice(0, 10);
      const e = evBy.get(d);
      daily.push({ date: d, views: e ? e.views : 0, searches: e ? e.searches : 0, orders: odBy.get(d) || 0 });
    }
    const t = await db.one(`SELECT count(*) FILTER (WHERE kind = 'view')::int AS views, count(*) FILTER (WHERE kind = 'part')::int AS part_views,
        count(*) FILTER (WHERE kind = 'search')::int AS searches, count(*) FILTER (WHERE kind = 'scan')::int AS scans,
        count(*) FILTER (WHERE kind = 'add')::int AS adds FROM site_events WHERE created_at >= ${since}`, [days]);
    const prev = await db.one(`SELECT count(*)::int AS n FROM site_events WHERE kind = 'view'
        AND created_at >= now() - make_interval(days => $2) AND created_at < ${since}`, [days, days * 2]);
    const orders = await db.one(`SELECT count(*)::int AS n FROM web_orders WHERE created_at >= ${since}`, [days]);
    const statuses = await db.q('SELECT status, count(*)::int AS n FROM web_orders GROUP BY status');
    const topParts = await db.q(`SELECT e.slug, p.name, count(*)::int AS c FROM site_events e LEFT JOIN products p ON p.slug = e.slug
      WHERE e.kind = 'part' AND e.slug IS NOT NULL AND e.created_at >= ${since} GROUP BY e.slug, p.name ORDER BY c DESC, e.slug LIMIT 8`, [days]);
    const topSearches = await db.q(`SELECT term, count(*)::int AS c, round(avg(results))::int AS avg_results FROM site_events
      WHERE kind = 'search' AND term IS NOT NULL AND created_at >= ${since} GROUP BY term ORDER BY c DESC, term LIMIT 8`, [days]);
    const none = await db.q(`SELECT term, count(*)::int AS c FROM site_events
      WHERE kind = 'search' AND term IS NOT NULL AND results = 0 AND created_at >= ${since} GROUP BY term ORDER BY c DESC, term LIMIT 8`, [days]);
    return {
      days,
      totals: { views: t.views, views_before: prev.n, part_views: t.part_views, searches: t.searches, scans: t.scans, adds: t.adds, orders: orders.n },
      daily,
      top_parts: topParts.map((x) => ({ slug: x.slug, name: x.name || x.slug, views: x.c })),
      top_searches: topSearches.map((x) => ({ term: x.term, count: x.c, results: x.avg_results || 0 })),
      no_results: none.map((x) => ({ term: x.term, count: x.c })),
      by_status: Object.fromEntries(statuses.map((s) => [s.status, s.n])),
    };
  });

  // ── Riders: the people who deliver website orders ───────────────────────────────────────────────
  r.get('/web-orders/riders', 'staff', async () => (await db.q('SELECT id, name, phone FROM riders ORDER BY lower(name) LIMIT 200')).map((x) => ({ id: String(x.id), name: x.name, phone: x.phone })));
  r.post('/web-orders/riders', 'staff', async (req) => {
    const body = v.body(req, { name: v.str({ minLength: 2, maxLength: 120 }), phone: v.str({ minLength: 7, maxLength: 30 }) });
    const row = await db.one('INSERT INTO riders (name, phone) VALUES ($1, $2) RETURNING id, name, phone', [body.name.trim(), body.phone.trim()]);
    return { id: String(row.id), name: row.name, phone: row.phone };
  }, { status: 201 });
  r.delete('/web-orders/riders/:id', 'staff', async (req) => {
    if (!UUID_OK.test(req.params.id)) throw notFound('Rider');
    const row = await db.one('DELETE FROM riders WHERE id = $1 RETURNING id', [req.params.id]);
    if (!row) throw notFound('Rider');
  });};
