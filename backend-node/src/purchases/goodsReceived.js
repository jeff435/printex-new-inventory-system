'use strict';
// Every time stock came in, read from the stock ledger, so a printed copy
// always matches what the system holds (purchases/goods_received.py).
const db = require('../db');
const { workbook, save, solid, font } = require('../lib/xlsx');
const { createPdf, mm } = require('../lib/pdf');
const c = require('./common');

async function fetchRows(days, branchId) {
  const where = db.where();
  where.add("m.reason = 'GOODS_RECEIVED'");
  if (days > 0) where.add('m.created_at >= now() - make_interval(days => ?)', days);
  if (branchId) where.add('m.branch_id = ?', branchId);
  const movements = await db.q(`SELECT m.*, p.name, p.sku, p.part_number, p.thumbnail_url, u.full_name
    FROM stock_movements m
    JOIN products p ON p.id = m.product_id
    LEFT OUTER JOIN users u ON u.id = m.user_id
    ${where} ORDER BY m.created_at DESC LIMIT 5000`, where.params);
  // Purchase-order receipts carry the order number, which gives the supplier.
  const refs = [...new Set(movements.map((m) => m.reference).filter((x) => x && x.startsWith('PO-')))];
  const suppliers = new Map(refs.length ? (await db.q(`SELECT p.purchase_number, s.name FROM purchases p
    JOIN suppliers s ON s.id = p.supplier_id WHERE p.purchase_number = ANY($1)`, [refs]))
    .map((x) => [x.purchase_number, x.name]) : []);
  return movements.map((m) => ({
    id: m.id, received_at: m.created_at || null, product_id: m.product_id, part_number: m.part_number,
    sku: m.sku, name: m.name, thumbnail_url: m.thumbnail_url, quantity: m.quantity_delta,
    stock_after: m.quantity_after, reference: m.reference || 'Direct receipt',
    supplier: suppliers.get(m.reference || '') || null, received_by: m.full_name || null, note: m.note,
  }));
}

const when = (iso) => (iso ? `${c.ddmmyyyy(iso)} ${iso.slice(11, 16)}` : '—');

async function renderPdf(rows, periodLabel) {
  const pdf = createPdf({
    landscape: true,
    margins: { left: 14 * mm, right: 14 * mm, top: 14 * mm, bottom: 14 * mm },
    title: 'Goods received',
  });
  const small = { size: 8.5, leading: 11 };
  pdf.title(c.COMPANY_NAME);
  pdf.heading2('GOODS RECEIVED', 6);
  pdf.paragraph(`${periodLabel} · printed ${c.printedNow()}`, small);
  pdf.spacer(6);
  pdf.rule({ thickness: 0.75, color: c.BORDER_GREY });
  pdf.spacer(8);

  const num = (text) => ({ text, align: 'right' });
  let total = 0;
  const lines = rows.map((r) => {
    total += r.quantity;
    return [
      when(r.received_at), c.flat(r.part_number || r.sku || '—'), c.flat(r.name), num(String(r.quantity)),
      num(String(r.stock_after)), c.flat(r.reference), c.flat(r.supplier || '—'), c.flat(r.received_by || '—'),
      { text: '', checkbox: true },
    ];
  });
  if (!rows.length) lines.push(['No goods received in this period.', '', '', '', '', '', '', '', '']);
  const widths = [28, 28, 70, 16, 18, 34, 34, 30, 14];
  const scale = pdf.width / widths.reduce((a, b) => a + b, 0);
  c.listTable(pdf, {
    widths: widths.map((w) => w * scale),
    head: ['Date', 'Part No.', 'Description', num('Qty in'), num('Stock now'), 'Reference', 'Supplier', 'Received by', 'Checked'],
    rows: lines,
    pad: 4,
    padY: 3,
    style: small,
  });
  pdf.spacer(6);
  pdf.paragraph(`${rows.length} receipt(s) · ${total} unit(s) received`, { ...small, bold: true, align: 'right' });
  pdf.spacer(18);
  pdf.paragraph('Checked by: ________________________________', small);
  pdf.spacer(8);
  pdf.paragraph('Signature and date: ________________________________', small);
  return pdf.end();
}

async function renderExcel(rows, periodLabel) {
  const wb = workbook();
  const ws = wb.addWorksheet('Goods received');
  const put = (row, column, value, style = {}) => {
    const cell = ws.getCell(row, column);
    if (value !== undefined && value !== null && value !== '') cell.value = value;
    Object.assign(cell, style);
  };
  put(1, 1, 'PRINTEX ENGINEERS — GOODS RECEIVED', { font: font({ bold: true, size: 14, color: '14151a' }) });
  put(2, 1, periodLabel);
  ['Date', 'Part No.', 'SKU', 'Description', 'Qty in', 'Stock now', 'Reference', 'Supplier', 'Received by', 'Note']
    .forEach((h, i) => put(4, i + 1, h, { font: font({ bold: true, color: 'FFFFFF' }), fill: solid('14151a') }));
  rows.forEach((x, i) => {
    [when(x.received_at), x.part_number, x.sku, x.name, x.quantity, x.stock_after, x.reference, x.supplier,
      x.received_by, x.note].forEach((value, n) => put(5 + i, n + 1, value));
  });
  const r = 5 + rows.length;
  const bold = { font: font({ bold: true }) };
  put(r + 1, 4, 'TOTAL UNITS', bold);
  put(r + 1, 5, rows.reduce((n, x) => n + x.quantity, 0), bold);
  [18, 16, 16, 42, 8, 10, 22, 22, 20, 30].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return save(wb);
}

module.exports = { fetchRows, renderPdf, renderExcel };
