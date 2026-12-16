'use strict';
// Debts: open to every staff role (secretary and up), as in backend/app/proforma/debts.py.
const { sendFile } = require('../http');
const { XLSX_TYPE } = require('../lib/xlsx');
const debts = require('../proforma/debts');

module.exports = (r) => {
  r.get('/debts', 'secretary', async () => debts.buildDebts());
  r.get('/debts/excel', 'secretary', async (req, res) => {
    sendFile(res, await debts.renderExcel(await debts.buildDebts()), XLSX_TYPE, 'printex_debts.xlsx');
  });
  r.get('/debts/pdf', 'secretary', async (req, res) => {
    sendFile(res, await debts.renderPdf(await debts.buildDebts()), 'application/pdf', 'printex_debts.pdf', 'inline');
  });
};
