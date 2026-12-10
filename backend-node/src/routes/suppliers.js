'use strict';
// Port of the suppliers part of backend/app/purchases/router.py
const db = require('../db');
const v = require('../validate');
const { notFound, invalid } = require('../errors');
const { sendFile } = require('../http');
const { XLSX_TYPE } = require('../lib/xlsx');
const docs = require('../purchases/documents');

const S = '/suppliers';
const DETAILS = {
  contact_person: v.opt(v.str()), phone: v.opt(v.str()), email: v.opt(v.str()), address: v.opt(v.str()),
  notes: v.opt(v.str()),
};
const supplierOut = (s) => ({
  name: s.name, contact_person: s.contact_person, phone: s.phone, email: s.email, address: s.address,
  notes: s.notes, id: s.id, is_active: s.is_active,
});

async function supplierOr404(conn, id) {
  const supplier = await conn.get('suppliers', id);
  if (!supplier) throw notFound('Supplier');
  return supplier;
}

const taggedParts = (supplierId) => db.q(`SELECT p.id AS product_id, p.name, p.sku, p.part_number, ps.price_usd
  FROM products p JOIN product_suppliers ps ON ps.product_id = p.id
  WHERE ps.supplier_id = $1 ORDER BY p.name`, [supplierId]);

// One row per part from every RECEIVED order, biggest spend first.
async function purchaseHistory(supplierId) {
  const rows = await db.q(`SELECT p.id, p.name, p.sku, p.part_number, sum(i.quantity) AS quantity,
      (sum(i.subtotal) * 100)::bigint AS cents, max(o.received_at) AS last
    FROM products p
    JOIN purchase_items i ON i.product_id = p.id
    JOIN purchases o ON o.id = i.purchase_id
    WHERE o.supplier_id = $1 AND o.status = 'received'
    GROUP BY p.id, p.name, p.sku, p.part_number
    ORDER BY sum(i.subtotal) DESC`, [supplierId]);
  return rows.map((x) => ({
    product_id: x.id, name: x.name, sku: x.sku, part_number: x.part_number,
    total_quantity: x.quantity || 0, total_spent_kes: x.cents || 0, last_purchased_at: x.last || null,
  }));
}

// A header can only carry latin-1.
const safeName = (name) => name.replace(/ /g, '_').replace(/[^\x20-\x7e\x80-\xff]/g, '_');

module.exports = (r) => {
  r.get(S, 'staff', async (req) => {
    const { active_only: active } = v.query(req, { active_only: v.def(v.bool(), true) });
    return (await db.find('suppliers', `${active ? 'WHERE is_active = true' : ''} ORDER BY name`, [])).map(supplierOut);
  });

  r.post(S, 'staff', async (req) => {
    const body = v.body(req, { name: v.str({ minLength: 1 }), ...DETAILS });
    return supplierOut(await db.insert('suppliers', body));
  }, { status: 201 });

  r.patch(`${S}/:id`, 'staff', async (req) => {
    const body = v.body(req, { name: v.opt(v.str({ minLength: 1 })), ...DETAILS, is_active: v.opt(v.bool()) });
    const supplier = await supplierOr404(db, req.params.id);
    return supplierOut(await db.update('suppliers', supplier, v.compact(body)));
  });

  // Only a supplier never bought from can be removed; others are deactivated.
  r.delete(`${S}/:id`, 'admin', async (req) => {
    const supplier = await supplierOr404(db, req.params.id);
    if (await db.one('SELECT id FROM purchases WHERE supplier_id = $1 LIMIT 1', [supplier.id])) {
      throw invalid(`Can't delete "${supplier.name}" — it has purchase order history. `
        + 'Deactivate it instead (toggle it off) to keep that history intact while hiding it from new purchase orders.');
    }
    await db.remove('suppliers', supplier.id);
  });

  r.get(`${S}/:id/tagged-parts`, 'staff', async (req) => {
    await supplierOr404(db, req.params.id);
    return taggedParts(req.params.id);
  });

  // Remember which parts this supplier sells us, by catalogue code or id.
  r.post(`${S}/:id/tag-parts`, 'staff', async (req) => {
    const body = v.body(req, { codes: v.def(v.list(v.str()), []), product_ids: v.def(v.list(v.str()), []) });
    return db.tx(async (t) => {
      const supplier = await supplierOr404(t, req.params.id);
      const codes = new Map();
      for (const piece of body.codes.flatMap((raw) => raw.split(/[;,\n]/))) {
        const code = piece.trim();
        if (code && !codes.has(code.toLowerCase())) codes.set(code.toLowerCase(), code);
      }
      const found = new Map();
      const unmatched = [];
      for (const [lower, code] of codes) {
        const matches = await t.q('SELECT id, name, sku, part_number FROM products WHERE lower(part_number) = $1 OR lower(sku) = $1', [lower]);
        if (!matches.length) unmatched.push(code);
        for (const p of matches) found.set(p.id, p);
      }
      if (body.product_ids.length) {
        for (const p of await t.q('SELECT id, name, sku, part_number FROM products WHERE id = ANY($1)', [body.product_ids])) {
          found.set(p.id, p);
        }
      }
      const existing = new Set((await t.q('SELECT product_id FROM product_suppliers WHERE supplier_id = $1', [supplier.id]))
        .map((x) => x.product_id));
      const tagged = [];
      const already = [];
      const key = (p) => (p.name || '').toLowerCase();
      for (const p of [...found.values()].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))) {
        const row = { product_id: p.id, name: p.name, sku: p.sku, part_number: p.part_number, price_usd: null };
        if (existing.has(p.id)) already.push(row);
        else {
          await t.insert('product_suppliers', { product_id: p.id, supplier_id: supplier.id });
          tagged.push(row);
        }
      }
      return { tagged, already_tagged: already, not_found: unmatched };
    });
  });

  r.delete(`${S}/:id/tagged-parts/:productId`, 'staff', async (req) => {
    await db.q('DELETE FROM product_suppliers WHERE supplier_id = $1 AND product_id = $2', [req.params.id, req.params.productId]);
  });

  // Every tag at once, as { product_id: [supplier_id] }.
  r.get(`${S}/tagged-parts/all`, 'staff', async () => {
    const out = {};
    for (const x of await db.q('SELECT product_id, supplier_id FROM product_suppliers')) {
      (out[x.product_id] ||= []).push(x.supplier_id);
    }
    return out;
  });

  // The two lists as documents.
  const download = (path, rows, render, type, suffix, disposition) => {
    r.get(`${S}/:id/${path}`, 'staff', async (req, res) => {
      const supplier = await supplierOr404(db, req.params.id);
      sendFile(res, await render(supplier, await rows(supplier.id)), type,
        `${safeName(supplier.name)}_${suffix}`, disposition);
    });
  };
  download('tagged-parts/pdf', taggedParts, docs.taggedPdf, 'application/pdf', 'tagged_parts.pdf', 'inline');
  download('tagged-parts/export/excel', taggedParts, docs.taggedExcel, XLSX_TYPE, 'tagged_parts.xlsx');
  download('purchase-history/pdf', purchaseHistory, docs.historyPdf, 'application/pdf', 'purchase_history.pdf', 'inline');
  download('purchase-history/export/excel', purchaseHistory, docs.historyExcel, XLSX_TYPE, 'purchase_history.xlsx');

  r.get(`${S}/:id/purchase-history`, 'staff', async (req) => {
    await supplierOr404(db, req.params.id);
    return purchaseHistory(req.params.id);
  });

  r.get(`${S}/analytics/spend-summary`, 'staff', async () => (await db.q(`SELECT s.id, s.name,
      count(DISTINCT o.id) AS orders, (coalesce(sum(o.total_amount), 0) * 100)::bigint AS cents, max(o.received_at) AS last
    FROM suppliers s JOIN purchases o ON o.supplier_id = s.id
    WHERE o.status = 'received' GROUP BY s.id, s.name ORDER BY sum(o.total_amount) DESC`)).map((x) => ({
    supplier_id: x.id, supplier_name: x.name, total_orders: x.orders || 0, total_spent_kes: x.cents || 0,
    last_purchased_at: x.last || null,
  })));
};
