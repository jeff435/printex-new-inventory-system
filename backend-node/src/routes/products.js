'use strict';
// Port of the products part of backend/app/products/router.py
const crypto = require('crypto');
const db = require('../db');
const v = require('../validate');
const slugify = require('../slugify');
const { STAFF } = require('../auth');
const { notFound, conflict, invalid } = require('../errors');
const { categoryOut, brandOut, childrenOf } = require('./catalog');

const numOrNull = (x) => (x === null || x === undefined ? null : Number(x));
const STATUSES = ['active', 'inactive', 'discontinued'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const stockStatus = (available, reorderPoint) => {
  if (available <= 0) return 'out_of_stock';
  return available <= reorderPoint ? 'low_stock' : 'in_stock';
};

// Stock summed over every branch, keyed by product id.
async function stockFor(ids) {
  const map = new Map();
  if (!ids.length) return map;
  const rows = await db.q(`SELECT product_id, coalesce(sum(quantity_on_hand), 0)::int AS qty,
      coalesce(sum(quantity_reserved), 0)::int AS reserved, coalesce(max(reorder_point), 0)::int AS rp
    FROM inventory_items WHERE product_id = ANY($1) GROUP BY product_id`, [ids]);
  for (const x of rows) map.set(x.product_id, x);
  return map;
}
const stockFields = (s = { qty: 0, reserved: 0, rp: 0 }) => ({
  quantity_on_hand: s.qty,
  reorder_point: s.rp,
  stock_status: stockStatus(Math.max(0, s.qty - s.reserved), s.rp),
});

async function suppliersFor(ids) {
  const map = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return map;
  const rows = await db.q(`SELECT ps.product_id, ps.supplier_id, ps.price_usd, s.name AS supplier_name
    FROM product_suppliers ps LEFT JOIN suppliers s ON s.id = ps.supplier_id
    WHERE ps.product_id = ANY($1) ORDER BY ps.created_at, ps.id`, [ids]);
  for (const x of rows) {
    map.get(x.product_id).push({ supplier_id: x.supplier_id, supplier_name: x.supplier_name, price_usd: x.price_usd });
  }
  return map;
}

// The full product record (GET one, create, update).
async function productOut(p) {
  const category = p.category_id ? await db.get('categories', p.category_id) : null;
  const brand = p.brand_id ? await db.get('brands', p.brand_id) : null;
  return {
    id: p.id, sku: p.sku, part_number: p.part_number, register_column: p.register_column,
    register_note: p.register_note, name: p.name, slug: p.slug, description: p.description,
    short_description: p.short_description, functionality: p.functionality, price_kes: p.price_kes,
    compare_price_kes: p.compare_price_kes, buying_price_usd: p.buying_price_usd, weight_grams: p.weight_grams,
    unit: p.unit, unit_value: numOrNull(p.unit_value), images: p.images || [], thumbnail_url: p.thumbnail_url,
    tags: p.tags || [], is_age_restricted: p.is_age_restricted, is_online_exclusive: p.is_online_exclusive,
    is_private_label: p.is_private_label, status: p.status, needs_pricing: p.needs_pricing,
    rating_avg: numOrNull(p.rating_avg), rating_count: p.rating_count,
    category: category ? categoryOut(category, (await childrenOf([category.id])).get(category.id)) : null,
    brand: brand ? brandOut(brand) : null,
    suppliers: (await suppliersFor([p.id])).get(p.id),
    quantity_on_hand: 0, reorder_point: 0, stock_status: 'out_of_stock',
  };
}

// ── Automatic identifiers ────────────────────────────────────────────────────
// PX-<segment>-00001, where the segment is the register letter or the first
// three characters of the category name.
function skuSegment(cat) {
  if (!cat || !cat.name) return 'GEN';
  const head = cat.name.split(' — ')[0].trim();
  if (head && head.length <= 3 && /^[\p{L}\p{N}]+$/u.test(head)) return head.toUpperCase();
  return cat.name.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 3) || 'GEN';
}

async function generateSku(categoryId) {
  const cat = categoryId ? await db.get('categories', categoryId) : null;
  const prefix = `PX-${skuSegment(cat)}-`;
  let highest = 0;
  for (const { sku } of await db.q('SELECT sku FROM products WHERE sku LIKE $1', [`${prefix}%`])) {
    const tail = sku.slice(prefix.length);
    if (/^\d+$/.test(tail)) highest = Math.max(highest, Number(tail));
  }
  for (let n = highest + 1; n <= highest + 50; n += 1) {
    const candidate = prefix + String(n).padStart(5, '0');
    if (!(await db.one('SELECT id FROM products WHERE sku = $1', [candidate]))) return candidate;
  }
  return prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
}

// Two parts may share a name but `slug` is unique.
async function uniqueSlug(text) {
  const base = (slugify(text) || 'part').slice(0, 480);
  let candidate = base;
  for (let n = 2; await db.one('SELECT id FROM products WHERE slug = $1', [candidate]); n += 1) candidate = `${base}-${n}`;
  return candidate;
}

const supplierRow = v.object({ supplier_id: v.str(), price_usd: v.opt(v.int({ ge: 0 })) });
// Field order follows the Python models, so error messages list them the same way.
const price = v.opt(v.int({ ge: 0 }));
const createFields = {
  functionality: v.opt(v.str()), sku: v.opt(v.str()), part_number: v.opt(v.str()),
  register_column: v.opt(v.str()), register_note: v.opt(v.str()), name: v.str({ minLength: 1 }), slug: v.opt(v.str()),
  description: v.opt(v.str()), short_description: v.opt(v.str()), category_id: v.opt(v.str()), brand_id: v.opt(v.str()),
  price_kes: v.int({ ge: 0 }), compare_price_kes: price, buying_price_usd: price, weight_grams: price,
  unit: v.opt(v.str()), unit_value: v.opt(v.float({ gt: 0 })), images: v.def(v.list(v.str()), []),
  thumbnail_url: v.opt(v.str()), tags: v.def(v.list(v.str()), []), is_age_restricted: v.def(v.bool(), false),
  min_age: price, is_online_exclusive: v.def(v.bool(), false), is_private_label: v.def(v.bool(), false),
  status: v.opt(v.str()), suppliers: v.def(v.list(supplierRow), []),
};
const updateFields = {
  functionality: v.opt(v.str()), name: v.opt(v.str({ minLength: 1 })), part_number: v.opt(v.str()),
  register_column: v.opt(v.str()), register_note: v.opt(v.str()), description: v.opt(v.str()),
  short_description: v.opt(v.str()), category_id: v.opt(v.str()), brand_id: v.opt(v.str()),
  price_kes: price, compare_price_kes: price, buying_price_usd: price, weight_grams: price,
  unit: v.opt(v.str()), unit_value: v.opt(v.float({ gt: 0 })), images: v.opt(v.list(v.str())),
  thumbnail_url: v.opt(v.str()), tags: v.opt(v.list(v.str())), is_age_restricted: v.opt(v.bool()),
  is_online_exclusive: v.opt(v.bool()), is_private_label: v.opt(v.bool()), status: v.opt(v.str()),
  suppliers: v.opt(v.list(supplierRow)),
};

const checkStatus = (status) => {
  if (!STATUSES.includes(status.toLowerCase())) throw invalid(`Invalid status: '${status}'`);
  return status.toLowerCase();
};

module.exports = (r) => {
  r.get('/products', 'optional', async (req) => {
    const q = v.query(req, {
      category_id: v.opt(v.str()), brand_id: v.opt(v.str()), search: v.opt(v.str()),
      min_price: v.opt(v.int()), max_price: v.opt(v.int()), in_stock: v.opt(v.bool()),
      is_online_exclusive: v.opt(v.bool()), status: v.opt(v.str()), stock_status: v.opt(v.str()),
      page: v.def(v.int({ ge: 1 }), 1), limit: v.def(v.int({ ge: 1, le: 500 }), 24),
    });
    const isStaff = Boolean(req.user) && STAFF.includes(req.user.role);
    const where = db.where();
    // Staff see every status; the public only active parts.
    if (!isStaff) where.add("p.status = 'ACTIVE'");
    else if (q.status) where.add('p.status = ?', q.status.toUpperCase());
    if (q.category_id) where.add('p.category_id = ?', q.category_id);
    if (q.brand_id) where.add('p.brand_id = ?', q.brand_id);
    if (q.search) {
      const like = `%${q.search}%`;
      where.add('p.name ILIKE ? OR p.description ILIKE ? OR p.sku ILIKE ? OR p.part_number ILIKE ?', like, like, like, like);
    }
    if (q.min_price !== null) where.add('p.price_kes >= ?', q.min_price);
    if (q.max_price !== null) where.add('p.price_kes <= ?', q.max_price);
    if (q.is_online_exclusive !== null) where.add('p.is_online_exclusive = ?', q.is_online_exclusive);

    // Same rule as the stock badges, so a filter and its badge agree.
    let join = '';
    if (isStaff && ['in_stock', 'low_stock', 'out_of_stock'].includes(q.stock_status)) {
      join = `LEFT JOIN (SELECT product_id AS pid, coalesce(sum(quantity_on_hand), 0) AS q,
        coalesce(sum(quantity_reserved), 0) AS r, coalesce(max(reorder_point), 0) AS rp
        FROM inventory_items GROUP BY product_id) inv ON inv.pid = p.id`;
      const avail = 'coalesce(inv.q - inv.r, 0)';
      const rp = 'coalesce(inv.rp, 0)';
      if (q.stock_status === 'out_of_stock') where.add(`${avail} <= 0`);
      else if (q.stock_status === 'low_stock') where.add(`${avail} > 0 AND ${avail} <= ${rp}`);
      else where.add(`${avail} > ${rp}`);
    }

    const { total } = await db.one(`SELECT count(*) AS total FROM products p ${join} ${where}`, where.params);
    const products = (await db.q(`SELECT p.*, c.name AS category_name FROM products p
      LEFT JOIN categories c ON c.id = p.category_id ${join} ${where}
      ORDER BY p.name, p.id OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit}`, where.params));

    const ids = products.map((p) => p.id);
    const [stock, suppliers] = await Promise.all([stockFor(ids), suppliersFor(ids)]);
    const items = products.map((p) => ({
      id: p.id, sku: p.sku, part_number: p.part_number, register_column: p.register_column, name: p.name,
      slug: p.slug, price_kes: p.price_kes, compare_price_kes: p.compare_price_kes,
      // Signed-out callers never get the purchase cost.
      buying_price_usd: req.user ? p.buying_price_usd : null,
      thumbnail_url: p.thumbnail_url, unit: p.unit, unit_value: numOrNull(p.unit_value),
      is_age_restricted: p.is_age_restricted, status: p.status.toLowerCase(), needs_pricing: p.needs_pricing,
      rating_avg: numOrNull(p.rating_avg), rating_count: p.rating_count, suppliers: suppliers.get(p.id),
      short_description: p.short_description,
      category_id: p.category_id, category_name: p.category_name,
      ...stockFields(stock.get(p.id)),
    }));
    return { items, total, page: q.page, limit: q.limit, pages: Math.floor((total + q.limit - 1) / q.limit) };
  });

  r.get('/products/:slugOrId', 'optional', async (req) => {
    const key = req.params.slugOrId;
    const [product] = await db.find('products', UUID.test(key) ? 'WHERE slug = $1 OR id = $2::uuid' : 'WHERE slug = $1',
      UUID.test(key) ? [key, key] : [key]);
    if (!product) throw notFound('Product');
    const out = await productOut(product);
    Object.assign(out, stockFields((await stockFor([product.id])).get(product.id)));
    if (!req.user) out.buying_price_usd = null;
    return out;
  });

  r.post('/products', 'catalog', async (req) => {
    const body = v.body(req, createFields);
    const { status, suppliers, sku: given, slug, ...data } = body;
    let sku = (given || '').trim();
    if (sku) {
      if (await db.one('SELECT id FROM products WHERE sku = $1', [sku])) throw conflict(`SKU '${sku}' already exists`);
    } else {
      sku = await generateSku(data.category_id);
    }
    const row = { sku, slug: await uniqueSlug((slug || '').trim() || data.name), ...data };
    if (status) row.status = checkStatus(status);
    // A part with no selling price yet is allowed, and marked as needing one.
    if (data.price_kes === 0) row.needs_pricing = true;
    const product = await db.tx(async (t) => {
      const created = await t.insert('products', row);
      for (const s of suppliers) {
        await t.insert('product_suppliers', { product_id: created.id, supplier_id: s.supplier_id, price_usd: s.price_usd });
      }
      return created;
    });
    return productOut(product);
  }, { status: 201 });

  r.patch('/products/:productId', 'catalog', async (req) => {
    const body = v.body(req, updateFields);
    const product = await db.get('products', req.params.productId);
    if (!product) throw notFound('Product');
    const { status, suppliers, ...changes } = v.compact(body);
    // A part given a selling price is no longer "not yet priced".
    if (changes.price_kes !== undefined) changes.needs_pricing = !(changes.price_kes > 0);
    if (status) changes.status = checkStatus(status);
    await db.tx(async (t) => {
      await t.update('products', product, changes);
      if (suppliers) { // an empty list clears them all
        await t.q('DELETE FROM product_suppliers WHERE product_id = $1', [product.id]);
        for (const s of suppliers) {
          await t.insert('product_suppliers', { product_id: product.id, supplier_id: s.supplier_id, price_usd: s.price_usd });
        }
      }
    });
    return productOut(product);
  });

  r.delete('/products/:productId', 'catalog', async (req) => {
    const product = await db.get('products', req.params.productId);
    if (!product) throw notFound('Product');
    await db.update('products', product, { status: 'inactive' });
  });
};
