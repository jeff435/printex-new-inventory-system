'use strict';
// Promotions: the "On offer" shelves on the public Sales website, managed from the inventory
// (port of backend/app/public_catalogue/promos.py).
//   GET    /public/promos   anyone - active promos inside their dates, with their parts (whitelisted card)
//   GET    /promos          staff
//   POST   /promos          staff
//   PATCH  /promos/:id      staff
//   DELETE /promos/:id      staff
const db = require('../db');
const v = require('../validate');
const { notFound } = require('../errors');

const MAX_PARTS = 24;
const UUID_OK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = (d) => (d ? new Date(d).toISOString() : null);
const clean = (x) => { const s = String(x == null ? '' : x).trim(); return s || null; };

const slugsOf = (raw) => (Array.isArray(raw) ? raw : []).filter((s) => typeof s === 'string');

const shape = (row) => ({
  id: String(row.id), title: row.title, blurb: row.blurb, badge: row.badge, part_slugs: slugsOf(row.part_slugs),
  starts_at: iso(row.starts_at), ends_at: iso(row.ends_at), is_active: Boolean(row.is_active), sort_order: Number(row.sort_order),
});

// Keep only parts that exist and are on sale, in the order given, without repeats.
async function knownSlugs(slugs) {
  const wanted = [...new Set(slugs.map((s) => String(s).trim()).filter(Boolean))].slice(0, MAX_PARTS);
  if (!wanted.length) return [];
  const rows = await db.q("SELECT slug FROM products WHERE slug = ANY($1) AND status = 'ACTIVE'", [wanted]);
  const have = new Set(rows.map((x) => x.slug));
  return wanted.filter((s) => have.has(s));
}

// The same whitelisted card the catalogue uses: no price, no stock count.
async function cards(slugs) {
  if (!slugs.length) return new Map();
  const rows = await db.q(`SELECT p.id, p.slug, p.name, p.part_number, p.short_description, p.unit, p.thumbnail_url,
      c.name AS category_name, c.slug AS category_slug
    FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.slug = ANY($1) AND p.status = 'ACTIVE'`, [slugs]);
  const stock = await db.q(`SELECT product_id, coalesce(sum(quantity_on_hand), 0)::int AS qty,
      coalesce(sum(quantity_reserved), 0)::int AS reserved, coalesce(max(reorder_point), 0)::int AS rp
    FROM inventory_items WHERE product_id = ANY($1) GROUP BY product_id`, [rows.map((p) => p.id)]);
  const byId = new Map(stock.map((s) => [s.product_id, s]));
  const out = new Map();
  for (const p of rows) {
    const s = byId.get(p.id) || { qty: 0, reserved: 0, rp: 0 };
    const avail = Math.max(0, s.qty - s.reserved);
    out.set(p.slug, {
      slug: p.slug, name: p.name, part_number: p.part_number, short_description: p.short_description, unit: p.unit,
      price_kes: null, thumbnail_url: p.thumbnail_url, category_name: p.category_name || null, category_slug: p.category_slug || null,
      availability: avail <= 0 ? 'on_request' : (avail <= s.rp ? 'limited' : 'in_stock'),
    });
  }
  return out;
}

module.exports = (r) => {
  r.get('/public/promos', 'public', async (req, res) => {
    const rows = await db.q(`SELECT * FROM promos WHERE is_active = true
      AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now())
      ORDER BY sort_order, created_at DESC LIMIT 12`);
    const every = [...new Set(rows.flatMap((x) => slugsOf(x.part_slugs)))];
    const byslug = await cards(every);
    const out = [];
    for (const x of rows) {
      const parts = slugsOf(x.part_slugs).map((s) => byslug.get(s)).filter(Boolean);
      if (!parts.length) continue; // an offer with nothing to show is hidden, not shown empty
      out.push({ id: String(x.id), title: x.title, blurb: x.blurb, badge: x.badge, ends_at: iso(x.ends_at), parts });
    }
    if (res && res.set) res.set('Cache-Control', 'public, max-age=30, s-maxage=60, stale-while-revalidate=300');
    return out;
  });

  r.get('/promos', 'staff', async () => (await db.q('SELECT * FROM promos ORDER BY sort_order, created_at DESC LIMIT 200')).map(shape));

  r.post('/promos', 'staff', async (req) => {
    const body = v.body(req, {
      title: v.str({ minLength: 2, maxLength: 120 }), blurb: v.opt(v.str({ maxLength: 300 })), badge: v.opt(v.str({ maxLength: 40 })),
      part_slugs: v.def(v.list(v.str({ maxLength: 200 }), { maxLength: MAX_PARTS }), []),
      starts_at: v.opt(v.datetime()), ends_at: v.opt(v.datetime()),
      is_active: v.def(v.bool(), true), sort_order: v.def(v.int({ ge: -1000, le: 1000 }), 0),
    });
    const slugs = await knownSlugs(body.part_slugs);
    const row = await db.one(`INSERT INTO promos (title, blurb, badge, part_slugs, starts_at, ends_at, is_active, sort_order)
      VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8) RETURNING *`,
      [body.title.trim(), clean(body.blurb), clean(body.badge), JSON.stringify(slugs), body.starts_at, body.ends_at, body.is_active, body.sort_order]);
    return shape(row);
  }, { status: 201 });

  r.patch('/promos/:id', 'staff', async (req) => {
    const body = v.body(req, {
      title: v.opt(v.str({ minLength: 2, maxLength: 120 })), blurb: v.opt(v.str({ maxLength: 300 })), badge: v.opt(v.str({ maxLength: 40 })),
      part_slugs: v.opt(v.list(v.str({ maxLength: 200 }), { maxLength: MAX_PARTS })),
      starts_at: v.opt(v.datetime()), ends_at: v.opt(v.datetime()), clear_dates: v.def(v.bool(), false),
      is_active: v.opt(v.bool()), sort_order: v.opt(v.int({ ge: -1000, le: 1000 })),
    });
    if (!UUID_OK.test(req.params.id)) throw notFound('Promo');
    const sets = [];
    const params = [req.params.id];
    const add = (column, value, cast = '') => { params.push(value); sets.push(`${column} = $${params.length}${cast}`); };
    if (body.title !== null) add('title', body.title.trim());
    if (body.blurb !== null) add('blurb', clean(body.blurb));
    if (body.badge !== null) add('badge', clean(body.badge));
    if (body.part_slugs !== null) add('part_slugs', JSON.stringify(await knownSlugs(body.part_slugs)), '::jsonb');
    if (body.clear_dates) sets.push('starts_at = NULL', 'ends_at = NULL');
    else {
      if (body.starts_at !== null) add('starts_at', body.starts_at);
      if (body.ends_at !== null) add('ends_at', body.ends_at);
    }
    if (body.is_active !== null) add('is_active', body.is_active);
    if (body.sort_order !== null) add('sort_order', body.sort_order);
    const row = sets.length
      ? await db.one(`UPDATE promos SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params)
      : await db.one('SELECT * FROM promos WHERE id = $1', params);
    if (!row) throw notFound('Promo');
    return shape(row);
  });

  r.delete('/promos/:id', 'staff', async (req) => {
    if (!UUID_OK.test(req.params.id)) throw notFound('Promo');
    const row = await db.one('DELETE FROM promos WHERE id = $1 RETURNING id', [req.params.id]);
    if (!row) throw notFound('Promo');
  });
};
