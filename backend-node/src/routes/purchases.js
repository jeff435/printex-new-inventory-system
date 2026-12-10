'use strict';
// Port of the purchases part of backend/app/purchases/router.py. A purchase is
// a draft until the goods arrive; receiving it is what adds the stock.
const crypto = require('crypto');
const db = require('../db');
const v = require('../validate');
const { notFound, invalid } = require('../errors');
const { sendFile } = require('../http');
const { XLSX_TYPE } = require('../lib/xlsx');
const { dec, mul, add, text } = require('../lib/decimal');
const { statusFor } = require('./inventory');
const docs = require('../purchases/documents');
const gr = require('../purchases/goodsReceived');
const { zulu } = require('../purchases/common');

const P = '/purchases';
const CODE_LETTERS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const newNumber = () => `PO-${Array.from({ length: 8 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('').toUpperCase()}`;

// Orders with their supplier and each line's part details.
async function load(conn, where, order = '') {
  const rows = await conn.q(`SELECT o.*, s.name AS supplier_name FROM purchases o
    LEFT OUTER JOIN suppliers s ON s.id = o.supplier_id ${where} ${order}`, where.params);
  const byId = new Map(rows.map((o) => [o.id, Object.assign(o, { items: [] })]));
  if (rows.length) {
    const items = await conn.q(`SELECT i.*, p.name AS product_name, p.sku AS product_sku, p.part_number AS product_part_number
      FROM purchase_items i LEFT OUTER JOIN products p ON p.id = i.product_id
      WHERE i.purchase_id = ANY($1)`, [[...byId.keys()]]);
    for (const item of items) byId.get(item.purchase_id).items.push(item);
  }
  return rows;
}
async function loadOne(conn, id) {
  const where = db.where();
  where.add('o.id = ?', id);
  const [order] = await load(conn, where);
  if (!order) throw notFound('Purchase');
  return order;
}

const purchaseOut = (o) => ({
  id: o.id, purchase_number: o.purchase_number, supplier_id: o.supplier_id, supplier_name: o.supplier_name,
  branch_id: o.branch_id, status: o.status, total_amount: String(o.total_amount), notes: o.notes,
  received_at: zulu(o.received_at), created_at: zulu(o.created_at),
  items: o.items.map((i) => ({
    id: i.id, product_id: i.product_id, product_name: i.product_name, product_sku: i.product_sku,
    product_part_number: i.product_part_number, quantity: i.quantity, unit_cost: String(i.unit_cost),
    subtotal: String(i.subtotal),
  })),
});
const sumOf = (items) => text(items.reduce((n, i) => add(n, dec(i.subtotal)), dec(0)));

// Add what arrived to one branch's stock, with the part's row locked.
async function stockIn(t, productId, branchId, quantity, movement) {
  const [found] = await t.find('inventory_items', 'WHERE product_id = $1 AND branch_id = $2 FOR UPDATE', [productId, branchId]);
  const item = found || await t.insert('inventory_items', { product_id: productId, branch_id: branchId });
  const next = item.quantity_on_hand + quantity;
  await t.update('inventory_items', item, {
    quantity_on_hand: next, stock_status: statusFor({ ...item, quantity_on_hand: next }),
  });
  await t.insert('stock_movements', {
    product_id: productId, branch_id: branchId, quantity_delta: quantity, quantity_after: next,
    reason: 'goods_received', ...movement,
  });
  return next;
}

const periodLabel = (days) => (days <= 0 ? 'All time' : `Last ${days} day${days !== 1 ? 's' : ''}`);
const goodsQuery = (req) => v.query(req, { days: v.def(v.int({ ge: 0 }), 30), branch_id: v.opt(v.str()) });

module.exports = (r) => {
  // Declared before "/purchases/:id" so "goods-received" is never read as an id.
  r.get(`${P}/goods-received`, 'staff', async (req) => {
    const q = goodsQuery(req);
    return gr.fetchRows(q.days, q.branch_id);
  });
  r.get(`${P}/goods-received/pdf`, 'staff', async (req, res) => {
    const q = goodsQuery(req);
    const rows = await gr.fetchRows(q.days, q.branch_id);
    sendFile(res, await gr.renderPdf(rows, periodLabel(q.days)), 'application/pdf', 'goods_received.pdf', 'inline');
  });
  r.get(`${P}/goods-received/excel`, 'staff', async (req, res) => {
    const q = goodsQuery(req);
    const rows = await gr.fetchRows(q.days, q.branch_id);
    sendFile(res, await gr.renderExcel(rows, periodLabel(q.days)), XLSX_TYPE, 'goods_received.xlsx');
  });

  // Book a part into stock without a purchase order.
  r.post(`${P}/goods-received`, 'staff', async (req) => {
    const body = v.body(req, {
      product_id: v.str(), branch_id: v.str(), quantity: v.int({ gt: 0 }), supplier_id: v.opt(v.str()), note: v.opt(v.str()),
    });
    return db.tx(async (t) => {
      const product = await t.get('products', body.product_id);
      if (!product) throw notFound('Part');
      const supplier = body.supplier_id ? await t.get('suppliers', body.supplier_id) : null;
      const onHand = await stockIn(t, product.id, body.branch_id, body.quantity, {
        reference: supplier ? `Direct receipt — ${supplier.name}` : 'Direct receipt',
        note: body.note, user_id: req.user.id,
      });
      return {
        product_id: product.id, name: product.name, part_number: product.part_number,
        added: body.quantity, quantity_on_hand: onHand,
      };
    });
  }, { status: 201 });

  r.get(P, 'staff', async (req) => {
    const q = v.query(req, { status: v.opt(v.str()), supplier_id: v.opt(v.str()) });
    const where = db.where();
    if (q.status) where.add('o.status = ?', q.status.toLowerCase());
    if (q.supplier_id) where.add('o.supplier_id = ?', q.supplier_id);
    return (await load(db, where, 'ORDER BY o.created_at DESC')).map(purchaseOut);
  });

  r.get(`${P}/:id`, 'staff', async (req) => purchaseOut(await loadOne(db, req.params.id)));
  r.get(`${P}/:id/pdf`, 'staff', async (req, res) => {
    const order = await loadOne(db, req.params.id);
    sendFile(res, await docs.orderPdf(order), 'application/pdf', `${order.purchase_number}.pdf`, 'inline');
  });
  r.get(`${P}/:id/export/excel`, 'staff', async (req, res) => {
    const order = await loadOne(db, req.params.id);
    sendFile(res, await docs.orderExcel(order), XLSX_TYPE, `${order.purchase_number}.xlsx`);
  });

  // A new order is a draft: stock is untouched until it is received.
  r.post(P, 'staff', async (req) => {
    const body = v.body(req, {
      supplier_id: v.str(), branch_id: v.str(), notes: v.opt(v.str()),
      items: v.list(v.object({ product_id: v.str(), quantity: v.int({ gt: 0 }), unit_cost: v.decimal({ ge: 0 }) }), { minLength: 1 }),
    });
    const lines = body.items.map((i) => ({ ...i, subtotal: text(mul(dec(i.quantity), dec(i.unit_cost))) }));
    const total = sumOf(lines);
    return db.tx(async (t) => {
      const row = await t.insert('purchases', {
        purchase_number: newNumber(), supplier_id: body.supplier_id, branch_id: body.branch_id, status: 'draft',
        total_amount: total, notes: body.notes, created_by_id: req.user.id,
      });
      for (const line of lines) await t.insert('purchase_items', { ...line, purchase_id: row.id });
      // The total is answered as worked out from what was sent, as Python does.
      return purchaseOut({ ...await loadOne(t, row.id), total_amount: total });
    });
  }, { status: 201 });

  // Receive all lines, or only those ticked; the rest become a new draft.
  r.post(`${P}/:id/receive`, 'staff', async (req) => {
    const body = v.body(req, { item_ids: v.opt(v.list(v.str())) });
    return db.tx(async (t) => {
      await t.q('SELECT 1 FROM purchases WHERE id = $1 FOR UPDATE', [req.params.id]);
      const order = await loadOne(t, req.params.id);
      if (order.status !== 'draft') throw invalid(`Purchase is already ${order.status}, cannot receive again`);

      let received = order.items;
      if (body.item_ids !== null) {
        const chosen = new Set(body.item_ids);
        received = order.items.filter((i) => chosen.has(i.id));
        if (!received.length) throw invalid('Tick at least one part that has arrived');
      }
      const left = order.items.filter((i) => !received.includes(i));
      const changes = { status: 'received', received_at: new Date().toISOString() };
      if (left.length) {
        const balance = await t.insert('purchases', {
          purchase_number: newNumber(), supplier_id: order.supplier_id, branch_id: order.branch_id, status: 'draft',
          total_amount: sumOf(left), notes: `Balance of ${order.purchase_number} — not delivered yet`,
          created_by_id: req.user.id,
        });
        for (const i of left) {
          await t.insert('purchase_items', {
            purchase_id: balance.id, product_id: i.product_id, quantity: i.quantity,
            unit_cost: i.unit_cost, subtotal: i.subtotal,
          });
          await t.remove('purchase_items', i.id);
        }
        changes.total_amount = sumOf(received);
      }
      for (const i of received) {
        await stockIn(t, i.product_id, order.branch_id, i.quantity, { reference: order.purchase_number, user_id: req.user.id });
      }
      await t.update('purchases', await t.get('purchases', order.id), changes);
      return purchaseOut(await loadOne(t, order.id));
    });
  });

  r.post(`${P}/:id/cancel`, 'staff', async (req) => db.tx(async (t) => {
    await t.q('SELECT 1 FROM purchases WHERE id = $1 FOR UPDATE', [req.params.id]);
    const order = await loadOne(t, req.params.id);
    if (order.status !== 'draft') throw invalid('Only a draft purchase can be cancelled');
    await t.update('purchases', await t.get('purchases', order.id), { status: 'cancelled' });
    return purchaseOut(await loadOne(t, order.id));
  }));
};
