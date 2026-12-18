'use strict';
// Public, read-only parts catalogue for the separate Printex Sales website
// (port of backend/app/public_catalogue/router.py).
//
// A WHITELIST: a field is sent only if it is written below. The staff product
// endpoints carry the USD purchase cost, supplier names, exact stock counts and the
// register notes — none of that may ever reach a customer-facing site.
//   * only ACTIVE parts;
//   * the selling price in KES cents, or null for parts that still need pricing
//     (PUBLIC_SHOW_PRICES=false hides every price);
//   * stock as a word — in_stock / limited / on_request — never a number;
//   * no suppliers, no buying price, no register notes, no SKU.
const db = require('../db');
const v = require('../validate');
const settings = require('../config');
const { notFound } = require('../errors');

const CACHE = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';
const MAX_IMAGES = 8;
const FROM = `FROM products p LEFT JOIN categories c ON c.id = p.category_id`;
const COLUMNS = 'p.*, c.name AS category_name, c.slug AS category_slug';

const likeOf = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

// Photo addresses as plain strings, whether stored as "url" or {"url": ...}.
function imagesOf(raw) {
  const out = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const url = item && typeof item === 'object' ? item.url : item;
    if (typeof url === 'string' && url.trim() && !out.includes(url.trim())) out.push(url.trim());
    if (out.length >= MAX_IMAGES) break;
  }
  return out;
}

const priceOf = (p) => {
  if (!settings.PUBLIC_SHOW_PRICES || p.needs_pricing) return null;
  return p.price_kes > 0 ? Number(p.price_kes) : null;
};

// product id -> { qty, reserved, rp }, summed over every branch
async function stockFor(ids) {
  const map = new Map();
  if (!ids.length) return map;
  const rows = await db.q(`SELECT product_id, coalesce(sum(quantity_on_hand), 0)::int AS qty,
      coalesce(sum(quantity_reserved), 0)::int AS reserved, coalesce(max(reorder_point), 0)::int AS rp
    FROM inventory_items WHERE product_id = ANY($1) GROUP BY product_id`, [ids]);
  for (const x of rows) map.set(x.product_id, x);
  return map;
}

function availabilityOf(s) {
  const { qty, reserved, rp } = s || { qty: 0, reserved: 0, rp: 0 };
  const avail = Math.max(0, qty - reserved);
  if (avail <= 0) return 'on_request';
  return avail <= rp ? 'limited' : 'in_stock';
}

const card = (p, stock) => ({
  slug: p.slug, name: p.name, part_number: p.part_number, short_description: p.short_description,
  unit: p.unit, price_kes: priceOf(p), thumbnail_url: p.thumbnail_url,
  category_name: p.category_name || null, category_slug: p.category_slug || null,
  availability: availabilityOf(stock.get(p.id)),
});

module.exports = (r) => {
  r.get('/public/parts', 'public', async (req, res) => {
    const q = v.query(req, {
      search: v.opt(v.str({ maxLength: 100 })), category: v.opt(v.str({ maxLength: 200 })),
      page: v.def(v.int({ ge: 1, le: 10000 }), 1), limit: v.def(v.int({ ge: 1, le: 60 }), 24),
    });
    const where = db.where();
    where.add("p.status = 'ACTIVE'");

    if (q.category) {
      const cat = await db.one('SELECT id FROM categories WHERE slug = $1 AND is_active = true', [q.category]);
      if (!cat) throw notFound('Category');
      const kids = await db.q('SELECT id FROM categories WHERE parent_id = $1', [cat.id]);
      where.add('p.category_id = ANY(?)', [cat.id, ...kids.map((k) => k.id)]);
    }
    const term = (q.search || '').trim();
    if (term) {
      const like = likeOf(term);
      where.add('p.name ILIKE ? OR p.part_number ILIKE ? OR p.short_description ILIKE ?', like, like, like);
    }

    const { total } = await db.one(`SELECT count(*)::int AS total ${FROM} ${where}`, where.params);
    const rows = await db.q(`SELECT ${COLUMNS} ${FROM} ${where}
      ORDER BY p.name, p.id OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit}`, where.params);
    const stock = await stockFor(rows.map((p) => p.id));

    if (res && res.set) res.set('Cache-Control', CACHE);
    return {
      items: rows.map((p) => card(p, stock)), total, page: q.page, limit: q.limit,
      pages: Math.floor((total + q.limit - 1) / q.limit),
    };
  });

  r.get('/public/parts/:slug', 'public', async (req, res) => {
    const p = await db.one(`SELECT ${COLUMNS} ${FROM} WHERE p.slug = $1 AND p.status = 'ACTIVE'`, [req.params.slug]);
    if (!p) throw notFound('Part');

    const related = p.category_id
      ? await db.q(`SELECT ${COLUMNS} ${FROM} WHERE p.category_id = $1 AND p.id <> $2 AND p.status = 'ACTIVE'
          ORDER BY p.name, p.id LIMIT 6`, [p.category_id, p.id])
      : [];
    const stock = await stockFor([p.id, ...related.map((x) => x.id)]);

    if (res && res.set) res.set('Cache-Control', CACHE);
    const photos = imagesOf(p.images);
    return {
      ...card(p, stock),
      description: p.description, functionality: p.functionality,
      images: photos.length ? photos : (p.thumbnail_url ? [p.thumbnail_url] : []),
      updated_at: p.updated_at ? new Date(p.updated_at).toISOString() : null,
      related: related.map((x) => card(x, stock)),
    };
  });

  // Every published part's address and last change, for the website's sitemap.xml.
  r.get('/public/sitemap', 'public', async (req, res) => {
    const rows = await db.q("SELECT slug, updated_at FROM products WHERE status = 'ACTIVE' ORDER BY slug LIMIT 50000");
    if (res && res.set) res.set('Cache-Control', CACHE);
    return rows.map((x) => ({ slug: x.slug, updated_at: x.updated_at ? new Date(x.updated_at).toISOString() : null }));
  });
};
