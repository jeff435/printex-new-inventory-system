'use strict';
// Port of backend/app/admin_ai/actions.py: the things the assistant can DO.
// Each one runs the same route function the web pages use, so the stock ledger,
// VAT, invoice numbering and validation are identical.
//
// Every signed-in staff member can adjust stock, edit part details, add
// categories and raise proforma invoices; only a director or the super admin may
// see or change prices. Each returns {done: true, ...} or {error: "..."}.
const db = require('../db');
const py = require('../lib/py');
const { AppError } = require('../errors');
const { callRoute } = require('../http');
const { topLevel, cleanName, childrenOf } = require('../routes/catalog');
const { statusFor } = require('../routes/inventory');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_UNITS = 1000000;

const norm = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (text) => String(text ?? '').toLowerCase().match(/[a-z0-9][a-z0-9.\-/]*/g) || [];
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const cents = (value) => py.pyRound(value * 100, 0);
const PN_CLEAN = "regexp_replace(lower(coalesce(part_number, '')), '[^a-z0-9]', '', 'g')";

// int() and float() as Python reads what a model sends.
function pyInt(x) {
  if (typeof x === 'number' && Number.isFinite(x)) return Math.trunc(x);
  if (typeof x === 'boolean') return Number(x);
  if (typeof x === 'string' && /^\s*[+-]?\d+\s*$/.test(x)) return Number(x);
  throw new Error(`invalid literal for int() with base 10: '${x}'`);
}
function pyFloat(x) {
  const n = typeof x === 'string' && !x.trim() ? NaN : Number(x);
  if (!Number.isFinite(n)) throw new Error(`could not convert string to float: '${x}'`);
  return n;
}

const actor = async (userId) => (userId ? db.get('users', userId) : null);
const canSeePrices = (user) => Boolean(user && (user.role === 'super_admin' || user.role === 'director'));

// ── Finding a part from words ────────────────────────────────────────────────
// SKU, part number (dots and dashes ignored), exact name, or a few words of the
// name -> [part, []] when it is unambiguous, else [null, candidates].
async function resolvePart(reference) {
  const ref = String(reference ?? '').trim();
  if (!ref) return [null, []];

  if (UUID_RE.test(ref)) {
    const part = await db.get('products', ref);
    if (part) return [part, []];
  }
  const [bySku] = await db.find('products', 'WHERE lower(sku) = $1', [ref.toLowerCase()]);
  if (bySku) return [bySku, []];

  const n = norm(ref);
  if (n) {
    const exact = await db.find('products',
      `WHERE ${PN_CLEAN} = $1 OR regexp_replace(lower(name), '[^a-z0-9]', '', 'g') = $1 LIMIT 5`, [n]);
    if (exact.length === 1) return [exact[0], []];
    if (exact.length > 1) return [null, exact];
  }

  const tokens = words(ref);
  if (!tokens.length) return [null, []];
  const where = db.where();
  for (const t of tokens) {
    const clean = norm(t);
    const hay = "lower(concat_ws(' ', name, part_number, sku)) LIKE ?";
    if (clean.length >= 4) where.add(`${hay} OR ${PN_CLEAN} LIKE ?`, `%${t}%`, `%${clean}%`);
    else where.add(hay, `%${t}%`);
  }
  const rows = await db.find('products', `${where} LIMIT 40`, where.params);
  if (rows.length === 1) return [rows[0], []];
  // Live parts first, then the shortest name (the tightest match).
  rows.sort((a, b) => Number(a.status !== 'active') - Number(b.status !== 'active')
    || [...a.name].length - [...b.name].length || compare(a.name.toLowerCase(), b.name.toLowerCase()));
  return [null, rows.slice(0, 8)];
}

const choices = (options) => options.map((o) => ({ name: o.name, sku: o.sku, part_number: o.part_number }));

function missingPart(part, options) {
  if (options.length) {
    return {
      error: `More than one part matches '${part}'. Ask the user which one (or use the exact SKU).`,
      matches: choices(options),
    };
  }
  return { error: `I couldn't find a part matching '${part}'.` };
}

async function branchFor(productId) {
  const stocked = await db.one('SELECT branch_id FROM inventory_items WHERE product_id = $1 LIMIT 1', [productId]);
  if (stocked) return stocked.branch_id;
  const branch = await db.one('SELECT id FROM branches WHERE is_active = true LIMIT 1');
  return branch ? branch.id : null;
}

async function itemAt(productId, branchId) {
  const [item] = await db.find('inventory_items', 'WHERE product_id = $1 AND branch_id = $2', [productId, branchId]);
  return item || null;
}
const onHand = async (productId, branchId) => (await itemAt(productId, branchId))?.quantity_on_hand || 0;

const signed = (n) => (n < 0 ? String(n) : `+${n}`);

// ── Stock ────────────────────────────────────────────────────────────────────
async function adjustStock({ user_id: userId, part, change = null, set_to: setTo = null, reason = 'correction', note = null }) {
  const user = await actor(userId);
  if (!user) return { error: 'Not signed in.' };
  const [prod, options] = await resolvePart(part);
  if (!prod) return missingPart(part, options);
  const branchId = await branchFor(prod.id);
  if (!branchId) return { error: 'There is no active branch to put stock in.' };

  const before = await onHand(prod.id, branchId);
  let delta;
  if (setTo !== null) delta = pyInt(setTo) - before;
  else if (change !== null) delta = pyInt(change);
  else return { error: 'Tell me either how many to add/remove (change) or the exact count (set_to).' };
  if (setTo !== null && pyInt(setTo) < 0) return { error: "Stock can't be negative." };
  if (delta === 0) {
    return {
      done: true, unchanged: true, part: prod.name, sku: prod.sku, on_hand: before,
      message: `${prod.name} already has exactly ${before} on hand — nothing to change.`,
    };
  }
  if (Math.abs(delta) > MAX_UNITS) {
    return {
      error: `${py.grouped(Math.abs(delta), 0)} units looks like a typo — I won't move more than ${py.grouped(MAX_UNITS, 0)} at once.`,
    };
  }

  const why = String(note ?? '').trim() || 'Changed by the Printex assistant';
  const received = delta > 0 && ['received', 'goods_received', 'restock', 'delivery'].includes(String(reason ?? '').toLowerCase());
  const params = { productId: prod.id, branchId };
  try {
    if (received) await callRoute('POST /inventory/restock/:productId/:branchId', { params, query: { quantity: delta, note: why }, user });
    else await callRoute('POST /inventory/adjust/:productId/:branchId', { params, query: { delta, note: why }, user });
  } catch (e) {
    if (e instanceof AppError) return { error: e.detail };
    throw e;
  }

  const item = await itemAt(prod.id, branchId);
  const after = item.quantity_on_hand;
  return {
    done: true, part: prod.name, sku: prod.sku, part_number: prod.part_number,
    before, after, change: after - before,
    stock_status: statusFor(item),
    open_in_app: `/admin/inventory?search=${prod.sku}`,
    undo: `adjust_stock with change ${signed(before - after)} puts it back`,
  };
}

// ── Part details ─────────────────────────────────────────────────────────────
async function categoryByName(name) {
  const cats = await db.q('SELECT * FROM categories WHERE is_active = true');
  const n = norm(name);
  const exact = cats.find((c) => norm(c.name) === n);
  if (exact) return [exact, []];
  const close = cats.filter((c) => n && (norm(c.name).includes(n) || n.includes(norm(c.name))));
  if (close.length === 1) return [close[0], []];
  return [null, (close.length ? close : cats).map((c) => c.name).slice(0, 12)];
}

async function updatePart({
  user_id: userId, part, name = null, part_number: partNumber = null, price_kes: priceKes = null,
  buying_price_usd: buyingUsd = null, reorder_point: reorderPoint = null, category = null,
  description = null, short_description: shortDescription = null, active = null,
}) {
  const user = await actor(userId);
  if (!user) return { error: 'Not signed in.' };
  const [prod, options] = await resolvePart(part);
  if (!prod) return missingPart(part, options);
  if ((priceKes !== null || buyingUsd !== null) && !canSeePrices(user)) {
    return { error: 'Prices and costs can only be changed by a director or the administrator.' };
  }

  const fields = {};
  const changed = {};
  const track = (label, from, to) => { changed[label] = { from, to }; };

  if (name !== null && String(name).trim()) {
    fields.name = String(name).trim();
    track('name', prod.name, fields.name);
  }
  if (partNumber !== null) {
    fields.part_number = String(partNumber).trim();
    track('part_number', prod.part_number, fields.part_number);
  }
  for (const [label, value] of [['price_kes', priceKes], ['buying_price_usd', buyingUsd]]) {
    if (value === null) continue;
    if (pyFloat(value) < 0) return { error: "A price can't be negative." };
    fields[label] = cents(pyFloat(value));
    track(label, (prod[label] || 0) / 100, pyFloat(value));
  }
  if (description !== null) {
    fields.description = String(description);
    track('description', (prod.description || '').slice(0, 80), fields.description.slice(0, 80));
  }
  if (shortDescription !== null) {
    fields.short_description = String(shortDescription);
    track('short_description', prod.short_description, fields.short_description);
  }
  if (category !== null) {
    const [cat, known] = await categoryByName(category);
    if (!cat) {
      return {
        error: `There's no category called '${category}'. Existing ones: ${known.join(', ')}. `
          + "I can create a new one with create_category if you'd like.",
      };
    }
    const old = prod.category_id ? await db.get('categories', prod.category_id) : null;
    fields.category_id = cat.id;
    track('category', old ? old.name : null, cat.name);
  }
  if (active !== null) {
    fields.status = active ? 'active' : 'inactive';
    track('status', prod.status, fields.status);
  }

  if (!Object.keys(fields).length && reorderPoint === null) {
    return { error: 'Nothing to change — tell me which detail to update (name, price, category, reorder level…).' };
  }

  try {
    if (Object.keys(fields).length) await callRoute('PATCH /products/:productId', { params: { productId: prod.id }, body: fields, user });
    if (reorderPoint !== null) {
      const level = pyInt(reorderPoint);
      if (level < 0) return { error: "The reorder level can't be negative." };
      const old = await db.tx(async (t) => {
        const items = await t.find('inventory_items', 'WHERE product_id = $1 FOR UPDATE', [prod.id]);
        const first = items.length ? items[0].reorder_point : null;
        for (const item of items) {
          await t.update('inventory_items', item, {
            reorder_point: level, stock_status: statusFor({ ...item, reorder_point: level }),
          });
        }
        return first;
      });
      track('reorder_point', old, level);
    }
  } catch (e) {
    if (e instanceof AppError) return { error: e.detail };
    console.error('update_part failed:', e);
    return { error: `Couldn't save that: ${e.message}` };
  }

  return {
    done: true, part: name ? String(name).trim() : prod.name, sku: prod.sku, changed,
    open_in_app: `/admin/products?open=${prod.id}`,
  };
}

// Create a part the way the "Add part" page does: the SKU is generated when none
// is given, and opening stock is booked through the stock ledger.
async function addProduct({
  name, sku = null, price_kes: priceKes = 0, part_number: partNumber = null, description = null, user_id: userId = null,
  category = null, buying_price_usd: buyingUsd = null, initial_stock: initialStock = null,
}) {
  const user = await actor(userId);
  const title = String(name ?? '').trim();
  if (!title) return { error: 'Give the part a name.' };
  // A secretary doesn't set prices; internal callers are already staff-gated.
  const privileged = user ? canSeePrices(user) : true;
  const price = privileged ? cents(pyFloat(priceKes || 0)) : 0;
  const cost = privileged && buyingUsd !== null ? cents(pyFloat(buyingUsd)) : null;

  let categoryId = null;
  if (category) {
    const [cat, known] = await categoryByName(category);
    if (!cat) {
      return {
        error: `There's no category called '${category}'. Existing ones: ${known.join(', ')}. `
          + 'I can create it first with create_category.',
      };
    }
    categoryId = cat.id;
  }

  if (String(partNumber ?? '').trim()) {
    const [existing] = await db.find('products', `WHERE ${PN_CLEAN} = $1 LIMIT 1`, [norm(partNumber)]);
    if (existing) {
      return {
        error: `A part with number ${partNumber} already exists: ${existing.name} (SKU ${existing.sku}). `
          + 'Update that one instead, or use a different part number.',
      };
    }
  }

  let created;
  try {
    created = await callRoute('POST /products', {
      user,
      body: {
        name: title, sku: sku || null, part_number: partNumber || null, description,
        price_kes: price, buying_price_usd: cost, category_id: categoryId,
      },
    });
  } catch (e) {
    if (e instanceof AppError) return { error: e.detail };
    console.error('add_product failed:', e);
    return { error: `Couldn't add that part: ${e.message}` };
  }

  const out = {
    created: true, done: true, product_id: created.id, name: created.name, sku: created.sku,
    price_kes: price / 100, open_in_app: `/admin/products?open=${created.id}`,
  };
  if (!privileged) out.note = 'Added without a price — a director or the administrator sets prices.';
  if (initialStock && pyInt(initialStock) > 0 && user) {
    const stock = await adjustStock({
      user_id: user.id, part: created.sku, change: pyInt(initialStock), reason: 'received',
      note: 'Opening stock when the part was added',
    });
    out.opening_stock = stock.done ? stock.after : stock.error;
  }
  return out;
}

// ── Categories ───────────────────────────────────────────────────────────────
async function listCategories() {
  const cats = await topLevel();
  const counts = new Map((await db.q('SELECT category_id, count(id) AS n FROM products GROUP BY category_id'))
    .map((x) => [x.category_id, x.n]));
  return { categories: cats.map((c) => ({ letter: c.code, name: c.name, parts: counts.get(c.id) || 0 })) };
}

async function createCategory({ user_id: userId, name }) {
  const user = await actor(userId);
  if (!user) return { error: 'Not signed in.' };
  const clean = cleanName(String(name ?? ''));
  if (!clean) return { error: 'Give the category a name.' };
  const existing = (await topLevel()).find((c) => norm(c.name) === norm(clean));
  if (existing) return { error: `'${existing.name}' already exists as category ${existing.code}.` };
  let cat;
  try {
    cat = await callRoute('POST /categories', { body: { name: clean }, user });
  } catch (e) {
    if (e instanceof AppError) return { error: e.detail };
    throw e;
  }
  return { done: true, category: cat.name, letter: cat.code, note: 'New categories take the next letter in the A, B, C… sequence.' };
}

// ── Proforma invoices ────────────────────────────────────────────────────────
async function createProformaInvoice({
  user_id: userId, customer_name: customerName, items, customer_phone: phone = null,
  customer_email: email = null, discount_pct: discountPct = 0, notes = null,
}) {
  const user = await actor(userId);
  if (!user) return { error: 'Not signed in.' };
  const customer = String(customerName ?? '').trim();
  if (!customer) return { error: 'Who is the invoice for? I need a customer name.' };
  if (!Array.isArray(items) || !items.length) return { error: 'The invoice needs at least one part with a quantity.' };

  const lines = [];
  const warnings = [];
  for (const raw of items) {
    const ref = String(raw.part || raw.name || '').trim();
    const given = raw.quantity === undefined ? 1 : raw.quantity;
    const text = String(given).trim();
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(text)) return { error: `'${given}' isn't a valid quantity for ${ref}.` };
    const qty = Number(text);
    if (qty <= 0) return { error: `Quantity for ${ref} must be more than zero.` };
    const [prod, options] = await resolvePart(ref);
    // Nothing has been created yet, so a bad line stops the whole invoice cleanly.
    if (!prod) return missingPart(ref, options);
    const unit = raw.unit_price_kes ?? null;
    const price = unit !== null ? cents(pyFloat(unit)) : prod.price_kes || 0;
    if (price === 0) warnings.push(`${prod.name} has no price yet, so it's on the invoice at KSh 0.`);
    const branch = await branchFor(prod.id);
    const have = branch ? await onHand(prod.id, branch) : 0;
    if (have < qty) warnings.push(`Only ${have} of ${prod.name} on hand — stock will only drop by what's available.`);
    lines.push({ product_id: prod.id, description: prod.name, part_number: prod.part_number, quantity: text, unit_price_kes: price });
  }

  let invoice;
  try {
    invoice = await callRoute('POST /proforma-invoices', {
      user,
      body: {
        customer_name: customer, customer_phone: phone, customer_email: email, notes,
        discount_pct: String(discountPct || 0), items: lines,
      },
    });
  } catch (e) {
    if (e instanceof AppError) return { error: e.detail };
    console.error('create_proforma_invoice failed:', e);
    return { error: `Couldn't create the invoice: ${e.message}` };
  }

  return {
    done: true, pi_number: invoice.pi_number, customer: invoice.customer_name, status: invoice.status,
    lines: invoice.items.map((i) => ({ part: i.description, quantity: Number(i.quantity) })),
    total_kes: invoice.total_kes / 100, vat_kes: invoice.tax_kes / 100,
    stock_note: 'Stock is deducted when the invoice is marked paid, not when it is raised.',
    warnings, open_in_app: '/admin/proforma-invoices',
  };
}

async function setInvoiceStatus({ user_id: userId, pi_number: piNumber, status }) {
  const user = await actor(userId);
  if (!user) return { error: 'Not signed in.' };
  let number = String(piNumber ?? '').trim().toUpperCase();
  if (/^\d+$/.test(number)) number = `PI-${String(Number(number)).padStart(6, '0')}`;
  const [invoice] = await db.find('proforma_invoices', 'WHERE pi_number = $1', [number]);
  if (!invoice) return { error: `I couldn't find proforma invoice ${piNumber}.` };
  const old = invoice.status;
  let out;
  try {
    out = await callRoute('PATCH /proforma-invoices/:id/status', {
      params: { id: invoice.id }, body: { status: String(status ?? '').toLowerCase() }, user,
    });
  } catch (e) {
    if (e instanceof AppError) return { error: e.detail };
    throw e;
  }
  let note = '';
  if (out.status === 'paid' && old !== 'paid') note = 'Its parts were taken off the shelf.';
  else if ((old === 'paid' || old === 'converted') && out.status !== 'paid') note = 'Its parts went back on the shelf.';
  else if (out.status === 'void' || out.status === 'expired') note = 'Any stock it had taken went back on the shelf.';
  return { done: true, pi_number: out.pi_number, from: old, to: out.status, note };
}

// ── Lists and history ────────────────────────────────────────────────────────
const STOCK = `LEFT JOIN (SELECT product_id AS pid, coalesce(sum(quantity_on_hand), 0)::int AS qty,
    coalesce(sum(quantity_reserved), 0)::int AS reserved, coalesce(max(reorder_point), 0)::int AS rp
  FROM inventory_items GROUP BY product_id) inv ON inv.pid = p.id`;
const stockStatus = (qty, reserved, rp) => statusFor({ quantity_on_hand: qty, quantity_reserved: reserved, reorder_point: rp });

// By category (name or letter), stock status and words, always with true totals.
async function listParts({ user_id: userId = null, category = null, status = 'any', query = null, limit = 25 }) {
  const showPrice = canSeePrices(await actor(userId));
  const top = Math.max(1, Math.min(pyInt(limit || 25), 60));
  const where = db.where();

  let resolved = null;
  if (category) {
    const cats = await topLevel();
    const key = String(category).trim();
    let match = key.length <= 2 ? cats.filter((c) => c.code.toLowerCase() === key.toLowerCase()) : [];
    if (!match.length) {
      const n = norm(key);
      match = cats.filter((c) => norm(c.name) === n);
      if (!match.length) match = cats.filter((c) => n && norm(c.name).includes(n));
    }
    const names = (list) => list.map((c) => `${c.code} — ${c.name}`);
    if (!match.length) return { error: `There's no category '${category}'.`, categories: names(cats) };
    if (match.length > 1) return { error: `'${category}' matches more than one category — which one?`, categories: names(match) };
    [resolved] = match;
    const children = (await childrenOf([resolved.id])).get(resolved.id);
    where.add('p.category_id = ANY(?)', [resolved.id, ...children.map((c) => c.id)]);
  }
  for (const t of words(query || '')) where.add("lower(concat_ws(' ', p.name, p.part_number, p.sku)) LIKE ?", `%${t}%`);

  const rows = await db.q(`SELECT p.name, p.sku, p.part_number, p.price_kes, coalesce(inv.qty, 0) AS qty,
      coalesce(inv.reserved, 0) AS reserved, coalesce(inv.rp, 0) AS rp
    FROM products p ${STOCK} ${where}`, where.params);
  const want = {
    out: 'out_of_stock', out_of_stock: 'out_of_stock', low: 'low_stock', low_stock: 'low_stock',
    in: 'in_stock', in_stock: 'in_stock',
  }[String(status || 'any').toLowerCase()];
  const counts = { in_stock: 0, low_stock: 0, out_of_stock: 0 };
  const shown = [];
  for (const p of rows) {
    const state = stockStatus(p.qty, p.reserved, p.rp);
    counts[state] += 1;
    if (!want || state === want) shown.push({ state, p });
  }
  const order = { out_of_stock: 0, low_stock: 1, in_stock: 2 };
  shown.sort((a, b) => order[a.state] - order[b.state] || a.p.qty - b.p.qty
    || compare(a.p.name.toLowerCase(), b.p.name.toLowerCase()));
  const out = {
    category: resolved ? `${resolved.code} — ${resolved.name}` : 'all categories',
    parts_in_scope: rows.length, counts_in_scope: counts, matching: shown.length,
    parts: shown.slice(0, top).map(({ state, p }) => ({
      name: p.name, sku: p.sku, part_number: p.part_number, on_hand: p.qty, status: state,
      ...(showPrice ? { price_kes: (p.price_kes || 0) / 100 } : {}),
    })),
  };
  if (shown.length > top) out.note = `Showing the first ${top} of ${shown.length}.`;
  return out;
}

async function getPartHistory({ part, limit = 12 }) {
  const [prod, options] = await resolvePart(part);
  if (!prod) return missingPart(part, options);
  const top = Math.max(1, Math.min(pyInt(limit || 12), 40));
  const rows = await db.find('stock_movements', `WHERE product_id = $1 ORDER BY created_at DESC LIMIT ${top}`, [prod.id]);
  return {
    part: prod.name, sku: prod.sku,
    movements: rows.map((m) => ({
      when: m.created_at || null, change: m.quantity_delta, after: m.quantity_after,
      reason: m.reason, reference: m.reference, note: m.note,
    })),
  };
}

// ── Schemas the model sees ───────────────────────────────────────────────────
const fn = (name, description, properties, required) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, ...(required ? { required } : {}) } },
});
const S = { type: 'string' };
const N = { type: 'number' };
const I = { type: 'integer' };
const STATUS_NAMES = ['draft', 'sent', 'accepted', 'paid', 'expired', 'void'];

const ACTION_SCHEMAS = [
  fn('adjust_stock', "Add or remove units of a part, or set its exact count. This really changes stock and is recorded in the ledger. Use 'change' for 'add 20' / 'remove 5' and 'set_to' for 'it should be 40' / 'we counted 40'. 'part' can be the SKU, part number, or a few words of the name; if several parts match you'll get a list back — ask the user which. Use reason 'received' when stock arrived from a supplier.", {
    part: S,
    change: { type: 'integer', description: 'Units to add (positive) or remove (negative).' },
    set_to: { type: 'integer', description: 'Exact on-hand count to set instead of a change.' },
    reason: { type: 'string', enum: ['received', 'correction'], description: "'received' = goods arrived; default 'correction'." },
    note: S,
  }, ['part']),
  fn('update_part', 'Edit a part: name, part number, selling price (KES), buying price (USD), reorder level, category, description, or deactivate/reactivate it. Prices are in whole currency units (price_kes 1500 = KSh 1,500; buying_price_usd 13 = $13). Prices only work for directors and the administrator.', {
    part: S, name: S, part_number: S, price_kes: N, buying_price_usd: N,
    reorder_point: { type: 'integer', description: 'Stock level at or below which the part counts as low.' },
    category: { type: 'string', description: 'Name of an existing category.' },
    description: S, short_description: S,
    active: { type: 'boolean', description: 'false hides the part from the catalogue; true brings it back.' },
  }, ['part']),
  fn('list_categories', 'The categories in order with their letters (A, B, C…) and how many parts each holds.', {}),
  fn('create_category', 'Create a new category. It automatically takes the next letter in the A, B, C… sequence.', { name: S }, ['name']),
  fn('create_proforma_invoice', "Raise a proforma invoice for a customer. Each item names a part (SKU, part number or name words) and a quantity; the price defaults to the part's catalogue price unless unit_price_kes is given. VAT is added automatically. Stock is NOT deducted until the invoice is marked paid. Needs a customer name and at least one item.", {
    customer_name: S, customer_phone: S, customer_email: S,
    discount_pct: { type: 'number', description: 'Percentage 0-100 off before VAT.' },
    notes: S,
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { part: S, quantity: N, unit_price_kes: { type: 'number', description: 'Whole KES; omit to use the catalogue price.' } },
        required: ['part', 'quantity'],
      },
    },
  }, ['customer_name', 'items']),
  fn('set_invoice_status', "Change a proforma invoice's status: draft, sent, accepted, paid, expired or void. Marking one PAID (only after it has been sent) takes its parts off the shelf; voiding or expiring it, or moving it back from paid, returns them.", {
    pi_number: { type: 'string', description: 'e.g. PI-000012 or just 12' },
    status: { type: 'string', enum: STATUS_NAMES },
  }, ['pi_number', 'status']),
  fn('list_parts', "Exact part list with true totals, filtered by category (name or letter A, B, C…), stock status (out_of_stock, low_stock, in_stock, any) and/or words in the name. Use this for 'how many parts in category X', 'which valves are out of stock', 'show everything low in Belts'. Prefer it over search_products for counting and for category / status questions.", {
    category: { type: 'string', description: 'Category name or its letter.' },
    status: { type: 'string', enum: ['any', 'out_of_stock', 'low_stock', 'in_stock'] },
    query: { type: 'string', description: 'Optional words that must appear in the part name / number.' },
    limit: I,
  }),
  fn('get_part_history', 'The most recent stock movements of one part (who/what added or removed units, and when).', { part: S, limit: I }, ['part']),
  fn('get_inventory_insights', "Analytics: health of the stock (in / low / out), units moved in the last 4 weeks, weekly movement, stock by category, fastest-moving parts, and the replenishment radar (parts to re-order, with days of cover and a suggested quantity). Use for 'what should I re-order', 'what sells fastest', 'how is stock doing'.", {}),
];

module.exports = {
  ACTION_SCHEMAS, resolvePart, actor, canSeePrices, norm, pyInt, pyFloat, STOCK, stockStatus, compare,
  adjustStock, updatePart, addProduct, listCategories, createCategory, createProformaInvoice, setInvoiceStatus,
  listParts, getPartHistory,
};
