'use strict';
// Reading, totalling and stock effects of proforma invoices (router.py helpers).
const db = require('../db');
const { dec, mul, toCents } = require('../lib/decimal');
const { statusFor } = require('../routes/inventory');

const VAT_RATE = '0.16'; // Kenya's standard rate; never taken from the client
const FULL_VISIBILITY = ['super_admin', 'director'];

// Invoices with their lines and the names of who raised and who recorded payment.
async function load(conn, where, order = '') {
  const rows = await conn.q(`SELECT i.*, c.full_name AS created_by_name, p.full_name AS paid_by_name
    FROM proforma_invoices i
    LEFT OUTER JOIN users c ON c.id = i.created_by_id
    LEFT OUTER JOIN users p ON p.id = i.paid_by_id
    ${where} ${order}`, where.params);
  const byId = new Map();
  for (const row of rows) {
    row.status = row.status.toLowerCase();
    row.items = [];
    byId.set(row.id, row);
  }
  if (rows.length) {
    const items = await conn.q(`SELECT * FROM proforma_invoice_items
      WHERE proforma_invoice_id = ANY($1) ORDER BY created_at`, [[...byId.keys()]]);
    for (const item of items) byId.get(item.proforma_invoice_id).items.push(item);
    for (const row of rows) row.payments = [];
    const payments = await conn.q(`SELECT * FROM proforma_payments
      WHERE proforma_invoice_id = ANY($1) ORDER BY paid_on, created_at`, [[...byId.keys()]]);
    for (const p of payments) byId.get(p.proforma_invoice_id).payments.push(p);
  }
  return rows;
}

// [paid so far, still owed] in cents. A paid invoice owes nothing, even an old
// one with no payment rows; any other owes its total minus the payments on file.
function paidAndBalance(inv) {
  if (inv.status === 'paid' || inv.status === 'converted') return [inv.total_kes, 0];
  const paid = (inv.payments || []).reduce((n, p) => n + p.amount_kes, 0);
  return [paid, Math.max(inv.total_kes - paid, 0)];
}
async function loadOne(conn, id) {
  const [invoice] = await load(conn, db.where().add('i.id = ?', id));
  return invoice || null;
}

const sumKind = (items, kind) => items.reduce((n, it) => n + ((it.kind || 'PART') === kind ? it.line_total_kes : 0), 0);

const serialize = (inv) => ({
  paid_total_kes: paidAndBalance(inv)[0],
  balance_kes: paidAndBalance(inv)[1],
  payments: (inv.payments || []).map((p) => ({
    id: p.id, amount_kes: p.amount_kes, paid_on: String(p.paid_on).slice(0, 10),
    method: p.method, reference: p.reference, note: p.note,
  })),
  id: inv.id, pi_number: inv.pi_number, customer_name: inv.customer_name, customer_phone: inv.customer_phone,
  customer_email: inv.customer_email, customer_address: inv.customer_address, branch_id: inv.branch_id,
  status: inv.status, notes: inv.notes, valid_until: inv.valid_until, invoice_date: inv.invoice_date || null,
  subtotal_kes: inv.subtotal_kes, discount_pct: String(inv.discount_pct), discount_kes: inv.discount_kes,
  tax_kes: inv.tax_kes, total_kes: inv.total_kes, created_by_id: inv.created_by_id,
  created_by_name: inv.created_by_name || null, created_at: inv.created_at || null,
  paid_on: inv.paid_on || null, payment_method: inv.payment_method, payment_reference: inv.payment_reference,
  paid_by_name: inv.paid_by_name || null,
  parts_subtotal_kes: sumKind(inv.items, 'PART'),
  services_subtotal_kes: sumKind(inv.items, 'SERVICE'),
  items: inv.items.map((it) => ({
    id: it.id, product_id: it.product_id, description: it.description, part_number: it.part_number,
    kind: it.kind || 'PART', quantity: String(it.quantity), unit_price_kes: it.unit_price_kes,
    line_total_kes: it.line_total_kes,
  })),
});

// Request lines -> rows to insert, with the catalogue part number copied onto
// each, so a reprint still shows the number the customer was quoted.
async function buildItems(conn, lines) {
  const ids = [...new Set(lines.map((l) => l.product_id).filter(Boolean))];
  const numbers = new Map(ids.length
    ? (await conn.q('SELECT id, part_number FROM products WHERE id = ANY($1)', [ids])).map((p) => [p.id, p.part_number])
    : []);
  let subtotal = 0;
  const items = lines.map((line) => {
    const lineTotal = toCents(mul(dec(line.quantity), dec(line.unit_price_kes)));
    subtotal += lineTotal;
    const typed = (line.part_number || '').trim() || null;
    return {
      product_id: line.product_id, description: line.description,
      part_number: typed || numbers.get(line.product_id) || null,
      kind: line.kind || 'PART', quantity: line.quantity, unit_price_kes: line.unit_price_kes,
      line_total_kes: lineTotal,
    };
  });
  return { items, subtotal };
}

// Inserted one at a time so the table keeps them in the order given.
async function insertItems(conn, invoiceId, items) {
  const saved = [];
  for (const item of items) {
    const row = await conn.insert('proforma_invoice_items', { ...item, proforma_invoice_id: invoiceId });
    saved.push({ ...row, quantity: item.quantity }); // answer with the quantity as sent, as Python does
  }
  return saved;
}

// VAT is charged on the subtotal after the discount.
function computeTotals(subtotal, discountPct) {
  const discount = toCents(mul(mul(dec(subtotal), dec(discountPct)), dec('0.01')));
  const taxable = subtotal - discount;
  const tax = toCents(mul(dec(taxable), dec(VAT_RATE)));
  return { discount_kes: discount, tax_kes: tax, total_kes: taxable + tax };
}

// The next number after the highest ever issued. The lock stops two people
// creating at once from getting the same one.
async function nextPiNumber(t) {
  await t.q("SELECT pg_advisory_xact_lock(hashtext('proforma_pi_number'))");
  const { highest } = await t.one('SELECT max(pi_number) AS highest FROM proforma_invoices');
  const digits = (highest || '').replace(/\D/g, '');
  return `PI-${String((digits ? Number(digits) : 0) + 1).padStart(6, '0')}`;
}

const lockItem = async (t, productId, branchId) => (await t.find('inventory_items',
  'WHERE product_id = $1 AND branch_id = $2 FOR UPDATE', [productId, branchId]))[0];

async function writeStock(t, item, next, movement) {
  await t.update('inventory_items', item, {
    quantity_on_hand: next, stock_status: statusFor({ ...item, quantity_on_hand: next }),
  });
  await t.insert('stock_movements', {
    product_id: item.product_id, branch_id: item.branch_id, quantity_after: next, ...movement,
  });
}

const LEDGER = "reference = $1 AND reason IN ('SALE', 'RETURN')";

// Put back whatever this invoice has taken off the shelf, working from the
// ledger, so it is safe to call twice and right after edits.
async function restoreStock(t, piNumber, userId, why) {
  const nets = await t.q(`SELECT product_id, branch_id, sum(quantity_delta) AS net FROM stock_movements
    WHERE ${LEDGER} GROUP BY product_id, branch_id`, [piNumber]);
  for (const { product_id: productId, branch_id: branchId, net } of nets) {
    const outstanding = -Number(net || 0);
    if (outstanding <= 0) continue;
    const item = await lockItem(t, productId, branchId);
    if (!item) continue;
    await writeStock(t, item, item.quantity_on_hand + outstanding, {
      quantity_delta: outstanding, reason: 'return', reference: piNumber,
      note: `Stock returned — proforma invoice ${piNumber} ${why}`, user_id: userId,
    });
  }
}

// Take the parts off the shelf when the invoice is paid. Never goes below zero,
// and does nothing if the ledger already shows them as out.
async function deductStock(t, items, branchId, piNumber, userId, why = 'marked paid') {
  const { net } = await t.one(`SELECT coalesce(sum(quantity_delta), 0) AS net FROM stock_movements WHERE ${LEDGER}`, [piNumber]);
  if (Number(net || 0) < 0) return;
  const target = branchId || (await t.one('SELECT id FROM branches WHERE is_active = true LIMIT 1'))?.id;
  if (!target) return;
  for (const line of items) {
    if (!line.product_id || (line.kind || 'PART') !== 'PART') continue;
    const item = await lockItem(t, line.product_id, target);
    if (!item || item.quantity_on_hand <= 0) continue;
    const take = Math.min(item.quantity_on_hand, Math.trunc(Number(line.quantity)));
    if (take <= 0) continue;
    await writeStock(t, item, item.quantity_on_hand - take, {
      quantity_delta: -take, reason: 'sale', reference: piNumber,
      note: `Deducted — proforma invoice ${piNumber} ${why}`, user_id: userId,
    });
  }
}

module.exports = {
  VAT_RATE, FULL_VISIBILITY, load, loadOne, paidAndBalance, serialize, buildItems, insertItems, computeTotals,
  nextPiNumber, restoreStock, deductStock,
};
