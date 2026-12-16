'use strict';
// Debts: open to every staff role (secretary and up), as in backend/app/proforma/debts.py.
const { sendFile } = require('../http');
const { XLSX_TYPE } = require('../lib/xlsx');
const debts = require('../proforma/debts');
const db = require('../db');
const v = require('../validate');
const service = require('../proforma/service');
const { notFound, forbidden, invalid } = require('../errors');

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
      return { customer_name: newName, invoices: ids.length };
    });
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
  r.get('/debts/excel', 'secretary', async (req, res) => {
    sendFile(res, await debts.renderExcel(await debts.buildDebts()), XLSX_TYPE, 'printex_debts.xlsx');
  });
  r.get('/debts/pdf', 'secretary', async (req, res) => {
    sendFile(res, await debts.renderPdf(await debts.buildDebts()), 'application/pdf', 'printex_debts.pdf', 'inline');
  });
};
