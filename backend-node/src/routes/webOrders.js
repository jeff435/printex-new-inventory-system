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
const STATUSES = ['new', 'contacted', 'quoted', 'closed', 'cancelled'];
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
          `INSERT INTO web_orders (reference, customer_name, phone, email, company, delivery, notes, items)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) RETURNING created_at`,
          [ref, name, phone, email, clean(body.company), clean(body.delivery), clean(body.notes), JSON.stringify(items)]);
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
    const rows = await db.q('SELECT reference, status, created_at, updated_at, items, phone FROM web_orders WHERE reference = $1', [ref]);
    const row = rows[0];
    if (!row || tail(body.phone).length < 7 || tail(row.phone) !== tail(body.phone)) throw notFound('Order');
    return {
      reference: row.reference, status: row.status,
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

  // How many orders are still 'new' and when the newest arrived: the admin screens poll this.
  r.get('/web-orders/summary', 'staff', async () => {
    const row = await db.one("SELECT count(*)::int AS n, max(created_at) AS latest FROM web_orders WHERE status = 'new'");
    return { new: row.n, latest_at: row.latest ? new Date(row.latest).toISOString() : null };
  });

  r.patch('/web-orders/:id', 'staff', async (req) => {
    const body = v.body(req, { status: v.literal(STATUSES) });
    if (!UUID_OK.test(req.params.id)) throw notFound('Order');
    const row = await db.one('UPDATE web_orders SET status = $1, updated_at = now() WHERE id = $2 RETURNING *', [body.status, req.params.id]);
    if (!row) throw notFound('Order');
    return shape(row);
  });
};
