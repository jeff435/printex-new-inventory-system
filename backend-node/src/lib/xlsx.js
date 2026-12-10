'use strict';
// Shared pieces for the Excel exports (the Python version uses openpyxl).
const ExcelJS = require('exceljs');

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const argb = (hex) => `FF${hex.replace('#', '').toUpperCase()}`;
const solid = (hex) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: argb(hex) }, bgColor: { argb: argb(hex) } });
const font = (o = {}) => ({
  name: 'Calibri', size: o.size || 11, bold: !!o.bold, italic: !!o.italic,
  ...(o.color ? { color: { argb: argb(o.color) } } : {}),
});
const thin = (hex) => {
  const side = { style: 'thin', color: { argb: argb(hex) } };
  return { top: side, bottom: side, left: side, right: side };
};
const letter = (n) => (n > 26 ? letter(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26));

// A value that starts with "=" becomes a formula; text() keeps it as text.
const formula = (f) => ({ formula: f.replace(/^=/, '') });

function workbook() {
  const wb = new ExcelJS.Workbook();
  // Formulas are written without stored results, so Excel works them out on open.
  wb.calcProperties.fullCalcOnLoad = true;
  return wb;
}
const save = async (wb) => Buffer.from(await wb.xlsx.writeBuffer());

module.exports = { XLSX_TYPE, workbook, save, solid, font, thin, letter, formula, argb };
