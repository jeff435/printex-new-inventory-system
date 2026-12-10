'use strict';
// Port of the inventory part of backend/app/products/router.py
const db = require('../db');
const v = require('../validate');
const { notFound, invalid } = require('../errors');
const { sendFile } = require('../http');
const { XLSX_TYPE } = require('../lib/xlsx');
const documents = require('../products/inventoryExport');

// Shared by the list, the letter tabs and the exports so their counts agree.
// Aliases: i = inventory_items, p = products.
function filters({ branch_id, search, stock_status, register_column }) {
  const where = db.where();
  if (branch_id) where.add('i.branch_id = ?', branch_id);
  if (stock_status) where.add('i.stock_status = ?', stock_status.toUpperCase());
  if (search) {
    const like = `%${search}%`;
    where.add('p.name ILIKE ? OR p.sku ILIKE ? OR p.part_number ILIKE ?', like, like, like);
  }
  if (register_column) {
    const letter = register_column.trim().toUpperCase();
    if (['OTHER', '-', 'NONE'].includes(letter)) where.add('p.register_column IS NULL');
    else if (/^[A-Z]$/.test(letter)) where.add('p.register_column = ?', letter);
    else throw invalid("register_column must be a letter A-Z or 'other'");
  }
  return where;
}

// Register order: A..Z, then parts without a letter; inside a letter by the
// number in the part code. The id keeps pages stable.
const ORDER = `p.register_column ASC NULLS LAST, coalesce(substring(p.sku from '([0-9]+)$')::int, 0), p.sku, i.id`;
const SELECT = `SELECT i.*, p.name AS p_name, p.sku AS p_sku, p.part_number AS p_part_number,
    p.thumbnail_url AS p_thumbnail_url, p.register_column AS p_register_column, p.unit AS p_unit,
    p.price_kes AS p_price_kes, p.buying_price_usd AS p_buying_price_usd
  FROM inventory_items i JOIN products p ON p.id = i.product_id`;

const inventoryOut = (x) => ({
  id: x.id, product_id: x.product_id, branch_id: x.branch_id, quantity_on_hand: x.quantity_on_hand,
  quantity_reserved: x.quantity_reserved, reorder_point: x.reorder_point, stock_status: x.stock_status.toLowerCase(),
  product: {
    id: x.product_id, name: x.p_name, sku: x.p_sku, part_number: x.p_part_number, thumbnail_url: x.p_thumbnail_url,
    register_column: x.p_register_column, unit: x.p_unit, price_kes: x.p_price_kes, buying_price_usd: x.p_buying_price_usd,
  },
});
const oneOut = async (id) => inventoryOut(await db.one(`${SELECT} WHERE i.id = $1`, [id]));

// Rows for the Excel and PDF exports.
async function exportRows(query) {
  const where = filters(query);
  const rows = await db.q(`SELECT i.*, p.sku, p.part_number, p.name AS product_name, b.name AS branch_name
    FROM inventory_items i JOIN products p ON p.id = i.product_id LEFT JOIN branches b ON b.id = i.branch_id
    ${where} ORDER BY ${ORDER}`, where.params);
  return rows.map((x) => ({
    sku: x.sku, part_number: x.part_number || '', product_name: x.product_name, branch_name: x.branch_name || '',
    quantity_on_hand: x.quantity_on_hand, quantity_reserved: x.quantity_reserved, reorder_point: x.reorder_point,
    stock_status: x.stock_status,
  }));
}

const statusFor = (item) => {
  const available = Math.max(0, item.quantity_on_hand - item.quantity_reserved);
  if (available <= 0) return 'out_of_stock';
  return available <= item.reorder_point ? 'low_stock' : 'in_stock';
};

// Change stock on one part at one branch inside a transaction, with the row
// locked, and write the ledger entry. `plan(item)` returns the new quantity.
async function moveStock(req, reason, note, createMissing, plan) {
  const { productId, branchId } = req.params;
  return db.tx(async (t) => {
    const lock = () => t.find('inventory_items', 'WHERE product_id = $1 AND branch_id = $2 FOR UPDATE', [productId, branchId]);
    let [item] = await lock();
    if (!item) {
      createMissing();
      item = await t.insert('inventory_items', { product_id: productId, branch_id: branchId });
    }
    const next = plan(item);
    const delta = next - item.quantity_on_hand;
    if (delta !== 0) {
      await t.update('inventory_items', item, {
        quantity_on_hand: next, stock_status: statusFor({ ...item, quantity_on_hand: next }),
      });
      await t.insert('stock_movements', {
        product_id: productId, branch_id: branchId, quantity_delta: delta, quantity_after: next,
        reason, note, user_id: req.user.id,
      });
    }
    return item.id;
  });
}

const FILTERS = {
  branch_id: v.opt(v.str()), search: v.opt(v.str()), stock_status: v.opt(v.str()), register_column: v.opt(v.str()),
};

module.exports = (r) => {
  // Without branch_id: stock across every branch.
  r.get('/inventory', 'staff', async (req) => {
    const q = v.query(req, { ...FILTERS, page: v.def(v.int({ ge: 1 }), 1), limit: v.def(v.int({ ge: 1, le: 200 }), 50) });
    const where = filters(q);
    const { total } = await db.one(`SELECT count(*) AS total FROM inventory_items i
      JOIN products p ON p.id = i.product_id ${where}`, where.params);
    const items = (await db.q(`${SELECT} ${where} ORDER BY ${ORDER}
      OFFSET ${(q.page - 1) * q.limit} LIMIT ${q.limit}`, where.params)).map(inventoryOut);
    // Buying (USD) prices are for the admin and director only.
    if (req.user.role === 'secretary') for (const o of items) o.product.buying_price_usd = null;
    return { items, total, page: q.page, limit: q.limit, pages: Math.max(1, Math.ceil(total / q.limit)) };
  });

  // One entry per register letter for the A-Z tabs.
  r.get('/inventory/letters', 'staff', async (req) => {
    const q = v.query(req, { branch_id: v.opt(v.str()), search: v.opt(v.str()), stock_status: v.opt(v.str()) });
    const where = filters(q);
    const found = new Map((await db.q(`SELECT p.register_column AS letter,
        count(DISTINCT p.id) AS parts,
        coalesce(sum(greatest(i.quantity_on_hand, 0)), 0)::bigint AS units,
        coalesce(sum(greatest(i.quantity_on_hand, 0)::bigint * coalesce(p.price_kes, 0)), 0)::bigint AS value_kes,
        coalesce(sum(greatest(i.quantity_on_hand, 0)::bigint * coalesce(p.buying_price_usd, 0)), 0)::bigint AS cost_usd
      FROM inventory_items i JOIN products p ON p.id = i.product_id ${where}
      GROUP BY p.register_column`, where.params)).map((x) => [x.letter, x]));

    const names = new Map();
    for (const x of await db.q(`SELECT p.register_column AS letter, c.name FROM products p
        JOIN categories c ON p.category_id = c.id WHERE p.register_column IS NOT NULL
        GROUP BY p.register_column, c.name`)) {
      if (!names.has(x.letter)) names.set(x.letter, x.name);
    }

    const privileged = req.user.role !== 'secretary';
    const letters = [...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)), null];
    const out = letters.map((letter) => {
      const x = found.get(letter);
      const row = {
        letter: letter || 'other',
        name: letter ? names.get(letter) || null : 'Older price-list parts',
        parts: x ? x.parts : 0,
        units: x ? x.units : 0,
      };
      if (privileged) {
        row.value_kes = (x ? x.value_kes : 0) / 100;
        row.cost_usd = (x ? x.cost_usd : 0) / 100;
      }
      return row;
    });
    return {
      letters: out,
      total_parts: out.reduce((n, x) => n + x.parts, 0),
      total_units: out.reduce((n, x) => n + x.units, 0),
    };
  });

  const stamp = () => new Date().toISOString().slice(0, 10);
  r.get('/inventory/export/excel', 'staff', async (req, res) => {
    const rows = await exportRows(v.query(req, FILTERS));
    sendFile(res, await documents.renderExcel(rows), XLSX_TYPE, `printex-inventory-${stamp()}.xlsx`);
  });
  // Quantities only, no prices, so it can be shared.
  r.get('/inventory/export/pdf', 'staff', async (req, res) => {
    const rows = await exportRows(v.query(req, FILTERS));
    sendFile(res, await documents.renderPdf(rows), 'application/pdf', `printex-inventory-${stamp()}.pdf`);
  });

  r.get('/inventory/:branchId', 'staff', async (req) => {
    const { low_stock_only: low } = v.query(req, { low_stock_only: v.def(v.bool(), false) });
    const rows = await db.q(`${SELECT} WHERE i.branch_id = $1
      ${low ? "AND i.stock_status IN ('LOW_STOCK', 'OUT_OF_STOCK')" : ''}`, [req.params.branchId]);
    return rows.map(inventoryOut);
  });

  r.patch('/inventory/:inventoryId', 'catalog', async (req) => {
    const body = v.body(req, {
      quantity_on_hand: v.opt(v.int({ ge: 0 })), reorder_point: v.opt(v.int({ ge: 0 })),
      reorder_quantity: v.opt(v.int({ ge: 0 })), bin_location: v.opt(v.str()),
    });
    const item = await db.get('inventory_items', req.params.inventoryId);
    if (!item) throw notFound('Inventory item');
    const changes = v.compact(body);
    changes.stock_status = statusFor({ ...item, ...changes });
    await db.update('inventory_items', item, changes);
    return oneOut(item.id);
  });

  r.post('/inventory/restock/:productId/:branchId', 'catalog', async (req) => {
    const { quantity, note } = v.query(req, { quantity: v.int({ gt: 0 }), note: v.opt(v.str()) });
    let created = false;
    const id = await moveStock(req, 'goods_received', note, () => { created = true; }, (item) => (
      created ? quantity : item.quantity_on_hand + quantity));
    return oneOut(id);
  });

  r.post('/inventory/adjust/:productId/:branchId', 'staff', async (req) => {
    const { delta, note } = v.query(req, { delta: v.int(), note: v.opt(v.str()) });
    if (delta === 0) throw invalid("Adjustment amount can't be zero");
    const id = await moveStock(req, 'stock_take', note, () => {
      if (delta < 0) throw invalid("There's no stock on hand for this part yet");
    }, (item) => {
      const next = item.quantity_on_hand + delta;
      if (next < 0) throw invalid(`Only ${item.quantity_on_hand} on hand — can't remove ${Math.abs(delta)}`);
      return next;
    });
    return oneOut(id);
  });

  // Stores exactly the number typed; sending it twice is harmless.
  r.post('/inventory/set/:productId/:branchId', 'staff', async (req) => {
    const { quantity, note } = v.query(req, { quantity: v.int({ ge: 0 }), note: v.opt(v.str()) });
    const id = await moveStock(req, 'stock_take', note, () => {}, () => quantity);
    return oneOut(id);
  });
};

module.exports.exportRows = exportRows;
module.exports.statusFor = statusFor;
