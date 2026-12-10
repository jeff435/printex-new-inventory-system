'use strict';
// The stock list as a workbook and as a PDF (products/inventory_excel.py).
// The Python version compares lower-case statuses with upper-case names, so its
// Low/Out of stock sheets come out empty and no row is coloured. Fixed here.
const { workbook, save, solid, font } = require('../lib/xlsx');
const { createPdf, mm, INK } = require('../lib/pdf');

const STATUS_LABEL = { OUT_OF_STOCK: 'Out of stock', LOW_STOCK: 'Low stock', IN_STOCK: 'In stock' };
const SHEET_TINT = { OUT_OF_STOCK: 'FDE2E2', LOW_STOCK: 'FEF3C7', IN_STOCK: 'DCFCE7' };
const PDF_TINT = { OUT_OF_STOCK: '#ffd6d6', LOW_STOCK: '#fff1b8', IN_STOCK: '#d4f1db' };
const HEADERS = ['SKU', 'Part No.', 'Product', 'Branch', 'On Hand', 'Reserved', 'Available', 'Reorder Point', 'Status'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const headStyle = { fill: solid('1F2937'), font: font({ bold: true, color: 'FFFFFF' }) };

function writeSheet(ws, rows) {
  HEADERS.forEach((h, i) => {
    const cell = ws.getCell(1, i + 1);
    cell.value = h;
    Object.assign(cell, headStyle, { alignment: { horizontal: 'center' } });
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  rows.forEach((item, n) => {
    const values = [item.sku, item.part_number || '—', item.product_name, item.branch_name, item.quantity_on_hand,
      item.quantity_reserved, Math.max(0, item.quantity_on_hand - item.quantity_reserved), item.reorder_point,
      STATUS_LABEL[item.stock_status] || item.stock_status];
    values.forEach((value, i) => {
      const cell = ws.getCell(n + 2, i + 1);
      cell.value = value;
      if (SHEET_TINT[item.stock_status]) cell.fill = solid(SHEET_TINT[item.stock_status]);
    });
  });
  [16, 20, 34, 20, 10, 10, 10, 14, 14].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
}

async function renderExcel(rows) {
  const low = rows.filter((x) => x.stock_status === 'LOW_STOCK');
  const out = rows.filter((x) => x.stock_status === 'OUT_OF_STOCK');
  const wb = workbook();
  const summary = wb.addWorksheet('Summary');
  const generated = new Date().toISOString().slice(0, 16).replace('T', ' ');
  summary.getCell('A1').value = 'Printex Inventory Report';
  summary.getCell('A1').font = font({ bold: true, size: 14 });
  summary.getCell('A2').value = `Generated: ${generated} UTC`;
  [['Metric', 'Count'], ['Total items in view', rows.length], ['Low stock', low.length], ['Out of stock', out.length]]
    .forEach(([a, b], i) => {
      summary.getCell(4 + i, 1).value = a;
      summary.getCell(4 + i, 2).value = b;
      if (i === 0) for (const col of [1, 2]) Object.assign(summary.getCell(4, col), headStyle);
    });
  summary.getColumn(1).width = 28;
  summary.getColumn(2).width = 16;
  writeSheet(wb.addWorksheet('All Inventory'), rows);
  writeSheet(wb.addWorksheet('Low Stock'), low);
  writeSheet(wb.addWorksheet('Out of Stock'), out);
  return save(wb);
}

async function renderPdf(rows) {
  const pdf = createPdf({
    landscape: true,
    margins: { left: 12 * mm, right: 12 * mm, top: 12 * mm, bottom: 12 * mm },
    title: 'Printex inventory',
  });
  const cell = { size: 8, leading: 10 };
  const now = new Date();
  const stamp = `${String(now.getUTCDate()).padStart(2, '0')} ${MONTHS[now.getUTCMonth()]} ${now.getUTCFullYear()} `
    + `${now.toISOString().slice(11, 16)} UTC`;
  const units = rows.reduce((n, x) => n + x.quantity_on_hand, 0);
  pdf.paragraph('Printex Engineers — Inventory', { size: 16, leading: 20, bold: true });
  pdf.paragraph(`${rows.length} stock lines · ${units.toLocaleString('en-US')} units · generated ${stamp}`, cell);
  pdf.spacer(8);
  if (!rows.length) {
    pdf.paragraph('No parts match these filters.', cell);
    return pdf.end();
  }
  const head = (text, align) => ({ text, bold: true, color: '#ffffff', align });
  const num = (value) => ({ text: String(value), align: 'right' });
  const fills = [{ from: [0, 0], to: [-1, 0], color: INK }];
  const body = rows.map((r, i) => {
    if (PDF_TINT[r.stock_status]) fills.push({ from: [0, i + 1], to: [-1, i + 1], color: PDF_TINT[r.stock_status] });
    return [r.sku, r.part_number || '—', r.product_name, r.branch_name, num(r.quantity_on_hand),
      num(r.quantity_reserved), num(r.reorder_point), STATUS_LABEL[r.stock_status] || r.stock_status];
  });
  const widths = [26, 36, 86, 32, 18, 18, 20, 25];
  const scale = pdf.width / widths.reduce((a, b) => a + b, 0);
  pdf.table({
    widths: widths.map((w) => w * scale),
    rows: [[head('SKU'), head('Part No.'), head('Product'), head('Branch'), head('On hand', 'right'),
      head('Reserved', 'right'), head('Reorder at', 'right'), head('Status')], ...body],
    header: 1,
    style: cell,
    fills,
  });
  return pdf.end();
}

module.exports = { renderExcel, renderPdf };
