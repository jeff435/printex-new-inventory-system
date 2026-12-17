'use strict';
// Debts: open to every staff role (secretary and up), as in backend/app/proforma/debts.py.
const { sendFile } = require('../http');
const { XLSX_TYPE } = require('../lib/xlsx');
const debts = require('../proforma/debts');
const db = require('../db');
const v = require('../validate');
const service = require('../proforma/service');
const { notFound, forbidden, invalid } = require('../errors');
const { localToday } = require('../proforma/common');

module.exports = (r) => {
  // Corrects a company's name on all of its proforma invoices (any status), so
  // the PI page and the Debts page agree.
  r.post('/debts/rename-company', 'secretary', async (req) => {
    const body = v.body(req, { old_name: v.str(), new_name: v.str() });
    const newName = body.new_name.trim().replace(/\s+/g, ' ');
    if (!newName) throw invalid("Type the company's new name");
    const key = debts.companyKey(body.old_name);
    return db.tx(async (t) => {
      const rows = await t.q('SELECT id, customer_name FROM proforma_invoices');
      const ids = rows.filter((x) => debts.companyKey(x.customer_name) === key).map((x) => x.id);
      if (!ids.length) throw notFound('Company');
      await t.q('UPDATE proforma_invoices SET customer_name = $1, updated_at = now() WHERE id = ANY($2::uuid[])', [newName, ids]);
      // Cheques are kept under the company's name, so they follow the rename.
      await t.q('UPDATE company_payments SET customer_name = $1, customer_key = $2, updated_at = now() WHERE customer_key = $3',
        [newName, debts.companyKey(newName), key]);
      return { customer_name: newName, invoices: ids.length };
    });
  });

  // Money a company paid (usually a cheque) when nobody knows which invoice it is for,
  // only whether it was for parts or services. It counts as paid by that company and comes
  // off what they owe, oldest invoice first. No invoice and no stock changes.
  r.post('/debts/cheques', 'secretary', async (req) => {
    const body = v.body(req, {
      customer_name: v.str({ minLength: 1, maxLength: 200 }),
      amount_kes: v.int({ gt: 0, le: 10 ** 12 }),
      applies_to: v.literal(['PARTS', 'SERVICES', 'UNKNOWN']),
      paid_on: v.opt(v.date()),
      reference: v.opt(v.str({ maxLength: 100 })),
      note: v.opt(v.str({ maxLength: 300 })),
    });
    const key = debts.companyKey(body.customer_name);
    const names = (await db.q('SELECT customer_name FROM proforma_invoices')).map((x) => x.customer_name)
      .filter((n) => debts.companyKey(n) === key);
    if (!names.length) throw notFound('Company');
    const today = localToday();
    const paidOn = body.paid_on || today;
    if (paidOn > today) throw invalid('The date on the cheque cannot be in the future');
    const name = String(names[0]).trim();
    const row = await db.one(
      `INSERT INTO company_payments (customer_key, customer_name, amount_kes, paid_on, method, applies_to, reference, note, recorded_by_id)
       VALUES ($1, $2, $3, $4, 'CHEQUE', $5, $6, $7, $8) RETURNING id::text AS id`,
      [key, name, body.amount_kes, paidOn, body.applies_to, (body.reference || '').trim() || null, (body.note || '').trim() || null, req.user.id],
    );
    return { id: row.id, customer_name: name, amount_kes: body.amount_kes, applies_to: body.applies_to, paid_on: paidOn };
  }, { status: 201 });

  // Removes a cheque entered by mistake, or one that has since been matched to an invoice
  // with Record payment (so it is not counted twice).
  r.delete('/debts/cheques/:id', 'secretary', async (req) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) throw notFound('Cheque');
    const gone = await db.q('DELETE FROM company_payments WHERE id = $1::uuid RETURNING id', [req.params.id]);
    if (!gone.length) throw notFound('Cheque');
  });

  // Deletes an invoice entered by mistake, whatever its status. Directors and
  // the administrator only; stock it took off the shelf is put back.
  r.delete('/debts/invoices/:id', 'secretary', async (req) => {
    if (!service.FULL_VISIBILITY.includes(req.user.role)) throw forbidden('Only a director or the administrator can delete an issued proforma invoice');
    await db.tx(async (t) => {
      await t.q('SELECT 1 FROM proforma_invoices WHERE id = $1 FOR UPDATE', [req.params.id]);
      const inv = await service.loadOne(t, req.params.id);
      if (!inv) throw notFound('Proforma invoice');
      if (inv.status === 'converted') throw invalid('This invoice was converted to a sale and cannot be deleted');
      await service.restoreStock(t, inv.pi_number, req.user.id, 'deleted');
      await t.remove('proforma_invoices', inv.id); // lines and payments go with it
    });
  });

  r.get('/debts', 'secretary', async () => debts.buildDebts());
  // Every company, or just ?company=<name> (that company's own statement).
  const reportData = async (req) => {
    const data = await debts.buildDebts();
    const name = v.query(req, { company: v.opt(v.str()) }).company;
    if (!name || !name.trim()) return data;
    const one = debts.onlyCompany(data, name);
    if (!one) throw notFound('Company');
    return one;
  };
  r.get('/debts/excel', 'secretary', async (req, res) => {
    sendFile(res, await debts.renderExcel(await reportData(req)), XLSX_TYPE, 'printex_debts.xlsx');
  });
  r.get('/debts/pdf', 'secretary', async (req, res) => {
    sendFile(res, await debts.renderPdf(await reportData(req)), 'application/pdf', 'printex_debts.pdf', 'inline');
  });
};
