'use strict';
// Categories and brands (from backend/app/products/router.py)
const db = require('../db');
const v = require('../validate');
const slugify = require('../slugify');
const { notFound, conflict } = require('../errors');

// The register letter is automatic: drop a hand-typed "(Category C)" suffix.
const cleanName = (name) => (name || '').replace(/\s*\(\s*Category\s+[A-Za-z]+\s*\)\s*$/i, '').trim();

// 0 -> A ... 25 -> Z, 26 -> AA
function codeFor(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const categoryOut = (c, children = [], code = null) => ({
  id: c.id, name: c.name, slug: c.slug, description: c.description, image_url: c.image_url,
  parent_id: c.parent_id, sort_order: c.sort_order, code, children,
});
const brandOut = (b) => ({ id: b.id, name: b.name, slug: b.slug, logo_url: b.logo_url });

// Sub-categories of the given ids, alphabetical.
async function childrenOf(ids, conn = db) {
  const map = new Map(ids.map((id) => [id, []]));
  if (ids.length) {
    for (const c of await conn.q('SELECT * FROM categories WHERE parent_id = ANY($1) ORDER BY name', [ids])) {
      map.get(c.parent_id).push(categoryOut(c));
    }
  }
  return map;
}

// Active top-level categories in register order, each with its letter.
async function topLevel(conn = db) {
  const cats = await conn.q(`SELECT * FROM categories WHERE is_active = true AND parent_id IS NULL
    ORDER BY sort_order, created_at, lower(name)`);
  // A letter is the category's own slot, so gaps in the register stay where they
  // are. With ties or blanks, fall back to plain order.
  const slots = cats.map((c) => c.sort_order);
  const explicit = slots.every((s) => s !== null && s >= 0) && new Set(slots).size === slots.length;
  cats.forEach((c, i) => { c.code = codeFor(explicit ? c.sort_order : i); });
  return cats;
}

async function listWithChildren() {
  const cats = await topLevel();
  const children = await childrenOf(cats.map((c) => c.id));
  return cats.map((c) => categoryOut(c, children.get(c.id), c.code));
}

async function oneWithCode(id) {
  const all = await listWithChildren();
  const found = all.find((c) => c.id === id);
  if (found) return found;
  const cat = await db.get('categories', id);
  return categoryOut(cat, (await childrenOf([id])).get(id));
}

const slugFrom = (body) => (body.slug ? body.slug.trim() : slugify(body.name));

module.exports = (r) => {
  r.get('/categories', 'public', async () => listWithChildren());

  r.post('/categories', 'catalog', async (req) => {
    const body = v.body(req, {
      name: v.str({ minLength: 1 }), slug: v.opt(v.str()), description: v.opt(v.str()), image_url: v.opt(v.str()),
      parent_id: v.opt(v.str()), sort_order: v.def(v.int(), 0),
    });
    const slug = slugFrom(body);
    if (await db.one('SELECT id FROM categories WHERE slug = $1', [slug])) {
      throw conflict(`Category with slug '${slug}' already exists`);
    }
    let sortOrder = body.sort_order;
    if (!body.parent_id && !sortOrder) {
      // first free letter in the A, B, C ... sequence
      const used = new Set((await db.q('SELECT sort_order FROM categories WHERE parent_id IS NULL AND is_active = true'))
        .map((x) => x.sort_order).filter((s) => s !== null));
      sortOrder = 0;
      while (used.has(sortOrder)) sortOrder += 1;
    }
    const cat = await db.insert('categories', {
      name: cleanName(body.name) || body.name, slug, description: body.description, image_url: body.image_url,
      parent_id: body.parent_id, sort_order: sortOrder,
    });
    return oneWithCode(cat.id);
  }, { status: 201 });

  // Swap with the neighbour, which changes the letter (up = earlier).
  r.post('/categories/:categoryId/move', 'catalog', async (req) => {
    const { direction } = v.query(req, { direction: v.str({ pattern: '^(up|down)$' }) });
    await db.tx(async (t) => {
      const cats = await topLevel(t);
      const idx = cats.findIndex((c) => c.id === req.params.categoryId);
      if (idx < 0) throw notFound('Category');
      const order = cats.map((c) => c.sort_order);
      const needsOrder = new Set(order).size !== order.length || order.some((s) => s === null || s < 0);
      const next = needsOrder ? cats.map((c, i) => i) : [...order];
      const j = direction === 'up' ? idx - 1 : idx + 1;
      if (j >= 0 && j < cats.length) [next[idx], next[j]] = [next[j], next[idx]];
      for (let i = 0; i < cats.length; i += 1) await t.update('categories', cats[i], { sort_order: next[i] });
    });
    return listWithChildren();
  });

  r.patch('/categories/:categoryId', 'catalog', async (req) => {
    const body = v.body(req, {
      name: v.opt(v.str({ minLength: 1 })), slug: v.opt(v.str()), description: v.opt(v.str()),
      image_url: v.opt(v.str()), parent_id: v.opt(v.str()), sort_order: v.opt(v.int()), is_active: v.opt(v.bool()),
    });
    const cat = await db.get('categories', req.params.categoryId);
    if (!cat) throw notFound('Category');
    const changes = v.compact(body);
    if (changes.name !== undefined) changes.name = cleanName(changes.name) || changes.name;
    await db.update('categories', cat, changes);
    return oneWithCode(cat.id);
  });

  r.delete('/categories/:categoryId', 'catalog', async (req) => {
    const cat = await db.get('categories', req.params.categoryId);
    if (!cat) throw notFound('Category');
    await db.update('categories', cat, { is_active: false });
  });

  r.get('/brands', 'public', async () => (await db.q('SELECT * FROM brands WHERE is_active = true ORDER BY name')).map(brandOut));

  r.post('/brands', 'catalog', async (req) => {
    const body = v.body(req, { name: v.str({ minLength: 1 }), slug: v.opt(v.str()), logo_url: v.opt(v.str()) });
    const slug = slugFrom(body);
    if (await db.one('SELECT id FROM brands WHERE slug = $1', [slug])) throw conflict(`Brand with slug '${slug}' already exists`);
    return brandOut(await db.insert('brands', { name: body.name, slug, logo_url: body.logo_url }));
  }, { status: 201 });
};

module.exports.categoryOut = categoryOut;
module.exports.brandOut = brandOut;
module.exports.childrenOf = childrenOf;
module.exports.topLevel = topLevel;
module.exports.cleanName = cleanName;
