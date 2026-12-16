'use strict';
// Port of backend/app/analytics/router.py.
//
// Money in these responses is in whole shillings / dollars. Prices are stored as
// integer cents (converted here, once); purchases and expenses are already whole.
// The reports and dashboards never divide what they are given.
const db = require('../db');
const v = require('../validate');
const { HttpError } = require('../errors');
const { sendFile, todayUtc } = require('../http');
const { XLSX_TYPE } = require('../lib/xlsx');
const py = require('../lib/py');
const { zulu } = require('../purchases/common');
const exchange = require('../analytics/rate');
const stock = require('../analytics/stockReport');
const insights = require('../analytics/insights');
const reports = require('../analytics/reports');
const excel = require('../analytics/excel');
const { buildDemand, customerKey } = require('../analytics/demand');
const demandExcel = require('../analytics/demandExcel');
const demandPdf = require('../analytics/demandPdf');

const PDF = 'application/pdf';
const privileged = (user) => user.role === 'super_admin' || user.role === 'director';
const money = (cents) => py.centsText(cents); // "12400.00", as the typed responses print it
const amount = (cents) => Number(cents || 0) / 100; // 12400, as the free-form responses print it
const whole = (value) => py.centsText(String(value ?? 0).replace(/^(-?\d+)(?:\.(\d{0,2}))?.*$/, (m, a, b = '') => a + b.padEnd(2, '0')));
const cents = (text) => BigInt(text.replace('.', ''));
const nowIso = () => new Date().toISOString().replace('Z', '000+00:00');
const file = (res, buffer, type, name, disposition) => sendFile(res, buffer, type, name, disposition);

const PERIOD = { start: v.opt(v.datetime()), end: v.opt(v.datetime()) };
const limited = (value) => v.def(v.int({ ge: 1, le: 1000 }), value);

// start <= column <= end, for whichever of the two was given.
function period(where, column, { start, end }) {
  if (start) where.add(`${column} >= ?`, start);
  if (end) where.add(`${column} <= ?`, end);
  return where;
}

// ── Figures ──────────────────────────────────────────────────────────────────

async function dashboard(user, months) {
  const all = privileged(user);
  const now = new Date();
  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
  const last30 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 29 * 86400000);
  const own = () => {
    const where = db.where();
    if (!all) where.add('created_by_id = ?', user.id);
    return where;
  };
  const byStatus = own();
  const byDay = own().add('created_at >= ?', last30.toISOString());
  const latest = own();

  const [rows, moved, statusRows, dayRows, recent, trend] = await Promise.all([
    db.q(`SELECT p.*, coalesce(inv.qty, 0) AS qty, coalesce(inv.reserved, 0) AS reserved, coalesce(inv.rp, 0) AS rp,
        c.name AS category_name
      FROM products p
      LEFT OUTER JOIN (SELECT product_id AS pid,
          coalesce(sum(quantity_on_hand), 0) AS qty,
          coalesce(sum(quantity_reserved), 0) AS reserved,
          coalesce(max(reorder_point), 0) AS rp
        FROM inventory_items GROUP BY product_id) inv ON inv.pid = p.id
      LEFT OUTER JOIN categories c ON c.id = p.category_id`),
    db.q(`SELECT date_trunc('month', created_at) AS b,
        coalesce(sum(greatest(quantity_delta, 0)), 0) AS received,
        coalesce(sum(greatest(-quantity_delta, 0)), 0) AS out
      FROM stock_movements WHERE created_at >= $1 AND reason != 'OPENING_BALANCE' GROUP BY 1`, [windowStart.toISOString()]),
    db.q(`SELECT status, count(id) AS count, coalesce(sum(total_kes), 0) AS value
      FROM proforma_invoices ${byStatus} GROUP BY status`, byStatus.params),
    db.q(`SELECT extract(isodow FROM created_at) AS day, count(id) AS count
      FROM proforma_invoices ${byDay} GROUP BY 1`, byDay.params),
    db.find('proforma_invoices', `${latest} ORDER BY created_at DESC LIMIT 5`, latest.params),
    db.one(`SELECT coalesce(sum(m.quantity_delta), 0) AS units,
        coalesce(sum(m.quantity_delta::bigint * p.price_kes::bigint), 0) AS value
      FROM stock_movements m JOIN products p ON p.id = m.product_id
      WHERE m.created_at >= now() - interval '30 days' AND m.reason != 'OPENING_BALANCE'`),
  ]);

  let inStock = 0;
  let low = 0;
  let out = 0;
  let units = 0;
  let value = 0;
  let cost = 0;
  const cats = new Map();
  const top = [];
  for (const p of rows) {
    const qty = Math.max(Number(p.qty), 0);
    const available = Math.max(0, qty - Number(p.reserved));
    const state = available <= 0 ? 'out_of_stock' : available <= Number(p.rp) ? 'low_stock' : 'in_stock';
    if (state === 'out_of_stock') out += 1;
    else if (state === 'low_stock') low += 1;
    else inStock += 1;
    units += qty;
    value += qty * (p.price_kes || 0);
    cost += qty * (p.buying_price_usd || 0);
    const name = p.category_name ?? 'Uncategorised';
    if (!cats.has(name)) cats.set(name, { name, parts: 0, units: 0, value: 0 });
    const c = cats.get(name);
    c.parts += 1;
    c.units += qty;
    c.value += qty * (p.price_kes || 0);
    top.push({ qty, p, state });
  }

  const totalUnits = units || 1;
  const categories = [...cats.values()].sort((a, b) => b.units - a.units).map((c) => ({
    name: c.name, parts: c.parts, units: c.units, share_pct: py.pyRound((c.units * 100) / totalUnits, 1),
    ...(all ? { value_kes: amount(c.value) } : {}),
  }));
  const topParts = top.sort((a, b) => b.qty - a.qty).slice(0, 8).map(({ qty, p, state }) => ({
    id: p.id, name: p.name, part_number: p.part_number, sku: p.sku, thumbnail_url: p.thumbnail_url,
    quantity_on_hand: qty, stock_status: state, category_name: p.category_name ?? null,
    ...(all ? { price_kes: amount(p.price_kes), buying_price_usd: amount(p.buying_price_usd) } : {}),
  }));

  const byMonth = new Map(moved.map((r) => [r.b.slice(0, 7), r]));
  const monthly = Array.from({ length: months }, (_, i) => {
    const first = new Date(Date.UTC(windowStart.getUTCFullYear(), windowStart.getUTCMonth() + i, 1));
    const key = first.toISOString().slice(0, 7);
    const r = byMonth.get(key);
    return { month: key, label: py.MONTHS[first.getUTCMonth()], received: r ? Number(r.received) : 0, out: r ? Number(r.out) : 0 };
  });

  const statuses = Object.fromEntries(statusRows.map((r) => [r.status.toLowerCase(), [Number(r.count), Number(r.value)]]));
  const of = (key) => statuses[key] || [0, 0];
  const pending = [of('sent'), of('accepted')];
  const weekdays = new Map(dayRows.map((r) => [Number(r.day), Number(r.count)]));
  const payload = {
    role: user.role,
    privileged: all,
    generated_at: nowIso(),
    parts: { total: rows.length, in_stock: inStock, low_stock: low, out_of_stock: out, units_on_hand: units },
    categories,
    monthly_movement: monthly,
    top_parts: topParts,
    proforma: {
      total: Object.values(statuses).reduce((n, [c]) => n + c, 0),
      by_status: Object.fromEntries(Object.entries(statuses).map(([k, [c]]) => [k, c])),
      open_count: of('draft')[0] + of('sent')[0] + of('accepted')[0],
      paid_count: of('paid')[0] + of('converted')[0],
      converted_count: of('paid')[0] + of('converted')[0], // the old name, kept for cached pages
      paid_value_kes: all ? amount(of('paid')[1] + of('converted')[1]) : null,
      weekday_last_30d: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
        .map((label, i) => ({ label, count: weekdays.get(i + 1) || 0 })),
      recent: recent.map((p) => ({
        id: p.id, pi_number: p.pi_number, customer_name: p.customer_name, status: p.status,
        ...(all ? { total_kes: amount(p.total_kes) } : {}),
        created_at: p.created_at,
      })),
    },
  };
  // Net units / value added (+) or taken out (-) in 30 days, at today's prices.
  payload.parts.units_change_30d = Number(trend.units || 0);
  if (all) {
    payload.money = {
      stock_value_change_30d_kes: amount(trend.value),
      stock_value_kes: amount(value),
      stock_cost_usd: amount(cost),
      pending_payments_kes: amount(pending[0][1] + pending[1][1]),
      pending_payments_count: pending[0][0] + pending[1][0],
      proforma_total_kes: amount(Object.values(statuses).reduce((n, [, x]) => n + x, 0)),
    };
  }
  return payload;
}

// The headline figures for a period. `echo` holds start and end as they are written back.
async function summary(range, echo) {
  const scalar = async (sql, params) => Object.values(await db.one(sql, params))[0];
  const lowStock = async (status) => Number(await scalar(
    'SELECT count(DISTINCT product_id) FROM inventory_items WHERE stock_status = $1', [status]));
  const totalParts = Number(await scalar('SELECT count(id) FROM products'));
  const [low, out] = [await lowStock('LOW_STOCK'), await lowStock('OUT_OF_STOCK')];
  // A part low at one branch and out at another is counted as out only.
  const both = Number(await scalar(`SELECT count(DISTINCT product_id) FROM inventory_items WHERE stock_status = 'LOW_STOCK'
    AND product_id IN (SELECT product_id FROM inventory_items WHERE stock_status = 'OUT_OF_STOCK')`));
  const qty = 'greatest(i.quantity_on_hand, 0)';
  const value = await db.one(`SELECT
      coalesce(sum(${qty}::bigint * coalesce(p.price_kes, 0)), 0) AS sales,
      coalesce(sum(${qty}::bigint * coalesce(p.buying_price_usd, 0)), 0) AS cost,
      count(DISTINCT CASE WHEN ${qty} > 0 AND coalesce(p.buying_price_usd, 0) <= 0 THEN p.id END) AS no_cost,
      count(DISTINCT CASE WHEN ${qty} > 0 AND coalesce(p.price_kes, 0) <= 0 THEN p.id END) AS no_price
    FROM inventory_items i JOIN products p ON i.product_id = p.id`);

  // Units and value moved for one reason. Manual "+" additions are stock takes that add.
  const moved = (reason, onlyAdded = false) => {
    const where = db.where();
    where.add('m.reason = ?', reason);
    if (onlyAdded) where.add('m.quantity_delta > 0');
    period(where, 'm.created_at', range);
    return db.one(`SELECT coalesce(sum(abs(m.quantity_delta)), 0) AS qty,
        coalesce(sum(abs(m.quantity_delta)::bigint * p.price_kes), 0) AS value
      FROM stock_movements m JOIN products p ON m.product_id = p.id ${where}`, where.params);
  };
  const [received, sales, manual, returns, damage] = await Promise.all([
    moved('GOODS_RECEIVED'), moved('SALE'), moved('STOCK_TAKE', true), moved('RETURN'), moved('DAMAGE'),
  ]);

  // The date the goods arrived / the money was spent; the entry date if unrecorded.
  const purchases = db.where().add("status = 'received'");
  period(purchases, 'coalesce(received_at, created_at)', range);
  const expenses = period(db.where(), 'coalesce(incurred_at, created_at)', range);
  const bought = await scalar(`SELECT coalesce(sum(total_amount), 0) FROM purchases ${purchases}`, purchases.params);
  const spent = await scalar(`SELECT coalesce(sum(amount), 0) FROM expenses ${expenses}`, expenses.params);
  const pending = await db.one(`SELECT count(id) AS count, coalesce(sum(total_kes), 0) AS value
    FROM proforma_invoices WHERE status IN ('SENT', 'ACCEPTED')`);

  const figures = {
    sales: money(sales.value), damage: money(damage.value), received: money(received.value),
    manual: money(manual.value), returns: money(returns.value),
  };
  // Going out minus coming in, from every source that changes the shelf.
  const net = cents(figures.sales) + cents(figures.damage) - cents(figures.received) - cents(figures.manual)
    - cents(figures.returns);
  return {
    period_start: echo.start,
    period_end: echo.end,
    total_parts: totalParts,
    low_stock_parts: Math.max(0, low - both),
    out_of_stock_parts: out,
    total_stock_value: money(value.sales),
    total_stock_cost_usd: money(value.cost),
    unpriced_cost_items: Number(value.no_cost),
    unpriced_sales_items: Number(value.no_price),
    goods_received_value: figures.received,
    goods_received_qty: Number(received.qty),
    manual_stock_added_value: figures.manual,
    manual_stock_added_qty: Number(manual.qty),
    sales_value: figures.sales,
    sales_qty: Number(sales.qty),
    returns_value: figures.returns,
    returns_qty: Number(returns.qty),
    damage_value: figures.damage,
    damage_qty: Number(damage.qty),
    total_expenses: whole(spent),
    total_purchases_value: whole(bought),
    net_movement_value: py.centsText(net),
    pending_payments_count: Number(pending.count),
    pending_payments_value: money(pending.value),
  };
}

const echoOf = (req) => ({ start: py.echoDatetime(req.query.start), end: py.echoDatetime(req.query.end) });

async function stockMovements(q) {
  const where = db.where();
  if (q.product_id) where.add('product_id = ?', q.product_id);
  if (q.branch_id) where.add('branch_id = ?', q.branch_id);
  if (q.reason) where.add('reason = ?', q.reason.toUpperCase());
  period(where, 'created_at', q);
  const rows = await db.find('stock_movements', `${where} ORDER BY created_at DESC LIMIT ${q.limit}`, where.params);
  return rows.map((m) => ({
    id: m.id, product_id: m.product_id, branch_id: m.branch_id, quantity_delta: m.quantity_delta,
    quantity_after: m.quantity_after, reason: m.reason, reference: m.reference, note: m.note, user_id: m.user_id,
    created_at: zulu(m.created_at),
  }));
}

async function topParts(q) {
  const where = period(db.where(), 'm.created_at', q);
  const rows = await db.q(`SELECT p.id, p.name, p.sku, p.part_number, sum(abs(m.quantity_delta)) AS qty,
      sum(abs(m.quantity_delta)::bigint * p.price_kes) AS value
    FROM stock_movements m JOIN products p ON m.product_id = p.id ${where}
    GROUP BY p.id, p.name, p.sku, p.part_number
    ORDER BY sum(abs(m.quantity_delta)) DESC, p.name ASC LIMIT ${q.limit}`, where.params);
  return rows.map((r) => ({
    product_id: r.id, product_name: r.name, sku: r.sku, part_number: r.part_number,
    quantity_moved: Number(r.qty || 0), value_moved: money(r.value),
  }));
}

// New stock per part: received purchase orders and manual "+" additions.
async function goodsReceived(q) {
  const where = db.where();
  where.add("m.reason = 'GOODS_RECEIVED' OR (m.reason = 'STOCK_TAKE' AND m.quantity_delta > 0)");
  period(where, 'm.created_at', q);
  const rows = await db.q(`SELECT p.id, p.name, p.sku, p.part_number, sum(m.quantity_delta) AS qty,
      sum(m.quantity_delta::bigint * p.price_kes) AS value, max(m.created_at) AS last_received_at
    FROM stock_movements m JOIN products p ON m.product_id = p.id ${where}
    GROUP BY p.id, p.name, p.sku, p.part_number
    ORDER BY max(m.created_at) DESC, p.name ASC LIMIT ${q.limit}`, where.params);
  return rows.map((r) => ({
    product_id: r.id, product_name: r.name, sku: r.sku, part_number: r.part_number,
    quantity_received: Number(r.qty || 0), value_received: money(r.value),
    last_received_at: zulu(r.last_received_at),
  }));
}

// Stock on hand by category, driven from the parts so that none are left out.
async function stockValue() {
  const qty = 'greatest(coalesce(i.quantity_on_hand, 0), 0)';
  const rows = await db.q(`SELECT c.id AS category_id, coalesce(c.name, 'Uncategorised') AS category_name,
      min(c.sort_order) AS sort_order, count(DISTINCT p.id) AS line_items,
      coalesce(sum(${qty}), 0) AS qty,
      coalesce(sum(${qty}::bigint * coalesce(p.buying_price_usd, 0)), 0) AS usd,
      coalesce(sum(${qty}::bigint * coalesce(p.price_kes, 0)), 0) AS kes,
      count(DISTINCT CASE WHEN ${qty} > 0 AND coalesce(p.buying_price_usd, 0) <= 0 THEN p.id END) AS no_cost,
      count(DISTINCT CASE WHEN ${qty} > 0 AND coalesce(p.price_kes, 0) <= 0 THEN p.id END) AS no_price
    FROM products p
    LEFT OUTER JOIN categories c ON p.category_id = c.id
    LEFT OUTER JOIN inventory_items i ON i.product_id = p.id
    GROUP BY c.id, c.name
    ORDER BY coalesce(min(c.sort_order), 9999) ASC, coalesce(c.name, 'Uncategorised') ASC`);
  return rows.map((r) => {
    // Slots 0-25 are the register's letters A-Z; 26 and 27 are AA and AB.
    const slot = r.sort_order;
    let column = null;
    if (r.category_id && slot !== null) {
      if (slot >= 0 && slot < 26) column = String.fromCharCode(65 + slot);
      else if (slot >= 26 && slot < 28) column = `A${String.fromCharCode(65 + slot - 26)}`;
    }
    return {
      category_id: r.category_id, category_name: r.category_name, register_column: column,
      line_items: Number(r.line_items), total_qty: Number(r.qty),
      stock_value_usd: money(r.usd), potential_sales_kes: money(r.kes),
      unpriced_cost_items: Number(r.no_cost), unpriced_sales_items: Number(r.no_price),
    };
  });
}

// Which customer bought which part, from paid invoices.
async function customerPurchases(q) {
  const where = db.where().add("pi.status IN ('PAID', 'CONVERTED')");
  period(where, 'pi.created_at', q);
  const rows = await db.q(`SELECT pi.customer_name, i.product_id,
      coalesce(i.part_number, p.part_number) AS part_number, i.description,
      sum(i.quantity) AS qty, sum(i.line_total_kes) AS value, count(DISTINCT pi.id) AS purchases
    FROM proforma_invoices pi
    JOIN proforma_invoice_items i ON i.proforma_invoice_id = pi.id
    LEFT OUTER JOIN products p ON i.product_id = p.id ${where}
    GROUP BY pi.customer_name, i.product_id, i.part_number, p.part_number, i.description
    ORDER BY sum(i.line_total_kes) DESC LIMIT ${q.limit}`, where.params);
  return rows.map((r) => ({
    customer_name: r.customer_name, product_id: r.product_id, part_number: r.part_number, description: r.description,
    total_quantity: String(r.qty), total_value_kes: money(r.value), purchase_count: Number(r.purchases),
  }));
}

// Out-of-stock and low-stock parts by category. Secretaries get no prices.
async function stockStatus(user, branchId) {
  const showPrice = privileged(user);
  const where = db.where().add("stock_status IN ('OUT_OF_STOCK', 'LOW_STOCK')");
  if (branchId) where.add('branch_id = ?', branchId);
  const items = await db.find('inventory_items', `${where}`, where.params);
  const products = new Map((await db.q(`SELECT p.id, p.name, p.sku, p.part_number, p.needs_pricing, p.price_kes,
      c.id AS category_id, c.name AS category_name
    FROM products p LEFT OUTER JOIN categories c ON c.id = p.category_id
    WHERE p.id = ANY($1)`, [items.map((i) => i.product_id)])).map((p) => [p.id, p]));

  const categories = new Map();
  let out = 0;
  let low = 0;
  for (const item of items) {
    const p = products.get(item.product_id);
    if (!p) continue;
    const key = p.category_id || 'uncategorised';
    if (!categories.has(key)) {
      categories.set(key, {
        category_id: p.category_id, category_name: p.category_name ?? 'Uncategorised', out_of_stock: [], low_stock: [],
      });
    }
    const part = {
      product_id: p.id, name: p.name, sku: p.sku, part_number: p.part_number,
      quantity_on_hand: item.quantity_on_hand, reorder_point: item.reorder_point, needs_pricing: p.needs_pricing,
      price_kes: showPrice ? money(p.price_kes) : null,
    };
    if (item.stock_status === 'out_of_stock') {
      categories.get(key).out_of_stock.push(part);
      out += 1;
    } else {
      categories.get(key).low_stock.push(part);
      low += 1;
    }
  }
  return {
    generated_at: new Date().toISOString().replace('Z', '000Z'),
    total_out_of_stock: out, total_low_stock: low, categories: [...categories.values()],
  };
}

async function demand(q, top = 15) {
  const where = db.where();
  where.add(q.paid_only ? "pi.status IN ('PAID', 'CONVERTED')"
    : "pi.status IN ('SENT', 'ACCEPTED', 'PAID', 'CONVERTED', 'EXPIRED')");
  const day = 'coalesce(pi.invoice_date, cast(pi.created_at AS date))';
  if (q.start) where.add(`${day} >= ?`, q.start.slice(0, 10));
  if (q.end) where.add(`${day} <= ?`, q.end.slice(0, 10));
  const rows = await db.q(`SELECT pi.id AS invoice_id, pi.customer_name, ${day} AS day, i.kind, i.description,
      coalesce(i.part_number, p.part_number) AS part_number, i.quantity, i.line_total_kes,
      pi.pi_number, pi.status
    FROM proforma_invoices pi
    JOIN proforma_invoice_items i ON i.proforma_invoice_id = pi.id
    LEFT OUTER JOIN products p ON i.product_id = p.id ${where}`, where.params);
  const data = buildDemand(rows, top);
  data.scope = q.paid_only ? 'paid' : 'all_quotes';
  return data;
}

const demandMeta = (q) => ({
  scope_label: q.paid_only ? 'Paid invoices only' : 'All quotations (sent, accepted, paid, expired)',
  period_label: q.start ? `since ${q.start.slice(0, 10)}` : 'All time',
});
const DEMAND = { paid_only: v.def(v.bool(), false), ...PERIOD };

// ── Routes ───────────────────────────────────────────────────────────────────
// Access: 'director' = director and administrator; 'secretary' = every staff role.
module.exports = (r) => {
  r.get('/analytics/exchange-rate', 'secretary', async () => {
    const rate = await exchange.getRate();
    return { usd_to_kes: Number(rate.text), updated_at: rate.updated_at };
  });

  // Only changes how dollar figures are converted for display.
  r.put('/analytics/exchange-rate', 'director', async (req) => {
    const body = v.body(req, { rate: v.decimal({ gt: 0, le: 10000 }) });
    return { usd_to_kes: Number(await exchange.setRate(body.rate)) };
  });

  r.get('/analytics/dashboard', 'secretary', async (req) => {
    const { months } = v.query(req, { months: v.def(v.int({ ge: 1, le: 24 }), 12) });
    return dashboard(req.user, months);
  });

  r.get('/analytics/summary', 'director', async (req) => summary(v.query(req, PERIOD), echoOf(req)));

  r.get('/analytics/summary/pdf', 'director', async (req, res) => {
    const data = await summary(v.query(req, PERIOD), echoOf(req));
    file(res, await reports.summary(data, await exchange.getRate()), PDF,
      `printex-analytics-summary-${todayUtc()}.pdf`, 'inline');
  });

  r.get('/analytics/stock-movements', 'director', async (req) => stockMovements(v.query(req, {
    product_id: v.opt(v.str()), branch_id: v.opt(v.str()), reason: v.opt(v.str()), ...PERIOD, limit: limited(200),
  })));

  r.get('/analytics/top-parts', 'director', async (req) => topParts(v.query(req, {
    ...PERIOD, limit: v.def(v.int({ ge: 1, le: 100 }), 15),
  })));

  r.get('/analytics/goods-received', 'director', async (req) => goodsReceived(v.query(req, { ...PERIOD, limit: limited(200) })));

  r.get('/analytics/goods-received/export/excel', 'director', async (req, res) => {
    const rows = await goodsReceived({ ...v.query(req, PERIOD), limit: 1000 });
    file(res, await excel.goodsReceived(rows), XLSX_TYPE, `printex-goods-received-${todayUtc()}.xlsx`);
  });

  r.get('/analytics/goods-received/pdf', 'director', async (req, res) => {
    const rows = await goodsReceived({ ...v.query(req, PERIOD), limit: 1000 });
    file(res, await reports.goodsReceived(rows), PDF, `printex-goods-received-${todayUtc()}.pdf`, 'inline');
  });

  r.get('/analytics/stock-value', 'director', async () => stockValue());

  r.get('/analytics/stock-value/export/excel', 'director', async (req, res) => {
    const rows = await stockValue();
    file(res, await excel.categoryValue(rows, await exchange.getRate()), XLSX_TYPE, `printex-stock-value-${todayUtc()}.xlsx`);
  });

  r.get('/analytics/stock-value/pdf', 'director', async (req, res) => {
    const rows = await stockValue();
    file(res, await reports.categoryValue(rows, await exchange.getRate()), PDF,
      `printex-stock-value-${todayUtc()}.pdf`, 'inline');
  });

  const BRANCH = { branch_id: v.opt(v.str()) };

  r.get('/analytics/inventory-insights', 'secretary', async (req) => {
    const q = v.query(req, BRANCH);
    return insights.build(privileged(req.user), q.branch_id);
  });

  r.get('/analytics/missing-details/pdf', 'secretary', async (req, res) => {
    const q = v.query(req, {
      field: v.str({ pattern: '^(price|cost|part_number)$' }), in_stock: v.def(v.bool(), false),
      category: v.opt(v.str()), search: v.def(v.str(), ''), ...BRANCH,
    });
    const showPrice = privileged(req.user);
    if (q.field === 'cost' && !showPrice) throw new HttpError(403, 'Buying prices are for directors and the administrator.');
    const rows = insights.selectMissing(await stock.buildRows(showPrice, q.branch_id), q.field, q.in_stock, q.category, q.search);
    file(res, await insights.renderMissingPdf(rows, q.field, showPrice, q.category), PDF, `printex-missing-${q.field}.pdf`);
  });

  r.get('/analytics/stock-status', 'secretary', async (req) => stockStatus(req.user, v.query(req, BRANCH).branch_id));

  r.get('/analytics/stock-status/pdf', 'secretary', async (req, res) => {
    const report = await stockStatus(req.user, v.query(req, BRANCH).branch_id);
    file(res, await reports.stockStatus(report), PDF, `printex-stock-status-${todayUtc()}.pdf`, 'inline');
  });

  r.get('/analytics/stock-status/export/excel', 'secretary', async (req, res) => {
    const report = await stockStatus(req.user, v.query(req, BRANCH).branch_id);
    file(res, await excel.stockStatus(report), XLSX_TYPE, `printex-stock-status-${todayUtc()}.xlsx`);
  });

  // The stock lists and their copies, for every staff role.
  const REPORT = { status: v.def(v.str(), 'all'), ...BRANCH };
  const stockList = async (req) => {
    const q = v.query(req, REPORT);
    const showPrice = privileged(req.user);
    const rows = await stock.buildRows(showPrice, q.branch_id);
    const filter = stock.FILTERS.includes(q.status) ? q.status : 'all';
    return { showPrice, filter, rows, matching: rows.filter((x) => stock.matches(x.status, filter)) };
  };

  r.get('/analytics/stock-report', 'secretary', async (req) => {
    const { showPrice, filter, rows, matching } = await stockList(req);
    return { generated_at: nowIso(), show_price: showPrice, filter, counts: stock.counts(rows), items: matching };
  });

  r.get('/analytics/stock-report/excel', 'secretary', async (req, res) => {
    const { showPrice, filter, matching } = await stockList(req);
    file(res, await stock.renderExcel(matching, filter, showPrice, req.user.full_name || ''), XLSX_TYPE,
      `printex-stock-${filter}-${todayUtc()}.xlsx`);
  });

  r.get('/analytics/stock-report/pdf', 'secretary', async (req, res) => {
    const { showPrice, filter, matching } = await stockList(req);
    file(res, await stock.renderPdf(matching, filter, showPrice), PDF, `printex-stock-${filter}-${todayUtc()}.pdf`, 'inline');
  });

  r.get('/analytics/movement-trend', 'secretary', async (req) => {
    const q = v.query(req, { range: v.def(v.str(), 'ytd'), ...BRANCH });
    return stock.movementTrend(stock.RANGES.includes(q.range) ? q.range : 'ytd', q.branch_id);
  });

  r.get('/analytics/recent-activity', 'secretary', async (req) => {
    const q = v.query(req, { limit: v.def(v.int({ ge: 1, le: 30 }), 6), ...BRANCH });
    const where = db.where();
    if (q.branch_id) where.add('m.branch_id = ?', q.branch_id);
    const rows = await db.q(`SELECT m.id, m.quantity_delta, m.reason, m.created_at, p.name, p.part_number, p.sku,
        p.thumbnail_url
      FROM stock_movements m JOIN products p ON p.id = m.product_id ${where}
      ORDER BY m.created_at DESC LIMIT ${q.limit}`, where.params);
    return rows.map((m) => ({
      id: m.id, name: m.name, part_number: m.part_number, sku: m.sku, thumbnail_url: m.thumbnail_url,
      quantity_delta: m.quantity_delta, reason: m.reason.toLowerCase(), created_at: m.created_at,
    }));
  });

  r.get('/analytics/customer-purchases', 'director', async (req) => (
    customerPurchases(v.query(req, { ...PERIOD, limit: limited(200) }))));

  r.get('/analytics/customer-purchases/export/excel', 'director', async (req, res) => {
    const rows = await customerPurchases({ ...v.query(req, PERIOD), limit: 1000 });
    file(res, await excel.customerPurchases(rows), XLSX_TYPE, `printex-customer-purchases-${todayUtc()}.xlsx`);
  });

  r.get('/analytics/customer-purchases/pdf', 'director', async (req, res) => {
    const rows = await customerPurchases({ ...v.query(req, PERIOD), limit: 1000 });
    file(res, await reports.customerPurchases(rows), PDF, `printex-customer-purchases-${todayUtc()}.pdf`, 'inline');
  });

  r.get('/analytics/export/excel', 'director', async (req, res) => {
    const q = v.query(req, PERIOD);
    const data = await summary(q, echoOf(req));
    const movements = await stockMovements({ ...q, limit: 1000 });
    const parts = await topParts({ ...q, limit: 15 });
    file(res, await excel.analytics(data, movements, parts, await exchange.getRate()), XLSX_TYPE,
      `printex-analytics-${todayUtc()}.xlsx`);
  });

  // What customers buy, and which companies buy it. Directors and administrator only.
  r.get('/analytics/demand', 'director', async (req) => {
    const q = v.query(req, { ...DEMAND, top: v.def(v.int({ ge: 5, le: 50 }), 15) });
    const data = await demand(q, q.top);
    delete data.all; // the full lists are for the downloads
    return data;
  });

  // One company on its own: what it buys most and least, its services and invoices.
  const COMPANY = { ...DEMAND, company: v.str({ minLength: 1, maxLength: 200 }) };
  const companyOf = async (q) => {
    const data = await demand(q);
    const key = customerKey(q.company);
    const co = data.company_buying.find((c) => c.customer === key);
    if (!co) throw new HttpError(404, 'That company has no quoted invoices in this period.');
    return co;
  };
  const slug = (name) => name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'company';

  r.get('/analytics/demand/company/excel', 'director', async (req, res) => {
    const q = v.query(req, COMPANY);
    const co = await companyOf(q);
    file(res, await demandExcel.renderCompany(co, demandMeta(q)), XLSX_TYPE, `printex-${slug(co.customer)}-purchases-${todayUtc()}.xlsx`);
  });

  r.get('/analytics/demand/company/pdf', 'director', async (req, res) => {
    const q = v.query(req, COMPANY);
    const co = await companyOf(q);
    file(res, await demandPdf.renderCompany(co, demandMeta(q)), PDF, `printex-${slug(co.customer)}-purchases-${todayUtc()}.pdf`, 'inline');
  });

  r.get('/analytics/demand/excel', 'director', async (req, res) => {
    const q = v.query(req, DEMAND);
    file(res, await demandExcel.render(await demand(q), demandMeta(q)), XLSX_TYPE, `printex-customer-demand-${todayUtc()}.xlsx`);
  });

  r.get('/analytics/demand/pdf', 'director', async (req, res) => {
    const q = v.query(req, DEMAND);
    file(res, await demandPdf.render(await demand(q), demandMeta(q)), PDF, `printex-customer-demand-${todayUtc()}.pdf`, 'inline');
  });
};
