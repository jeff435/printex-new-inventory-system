'use strict';
// The purchase order sent to a supplier, and a supplier's two parts lists
// (purchases/pdf.py, excel_export.py and parts_list_export.py).
const { workbook, save, solid, font } = require('../lib/xlsx');
const { createPdf, mm } = require('../lib/pdf');
const c = require('./common');

const NAVY_HEX = '14151a';
const title = (status) => status.charAt(0).toUpperCase() + status.slice(1);
const SMALL = { size: 9, leading: 12 };

function companyPdf(docTitle, heading) {
  const pdf = createPdf({ margins: { left: 18 * mm, right: 18 * mm, top: 16 * mm, bottom: 16 * mm }, title: docTitle });
  pdf.title(c.COMPANY_NAME);
  for (const line of c.COMPANY_ADDRESS_LINES) pdf.paragraph(line, SMALL);
  pdf.spacer(10);
  pdf.rule({ thickness: 0.75, color: c.BORDER_GREY });
  pdf.spacer(8);
  pdf.heading2(heading);
  return pdf;
}

async function orderPdf(po) {
  const pdf = companyPdf(`Purchase Order ${po.purchase_number}`, 'PURCHASE ORDER');
  pdf.paragraph([{ text: 'PO Number: ' }, { text: po.purchase_number, bold: true }], SMALL);
  pdf.paragraph(`Date: ${po.created_at ? c.ddmmyyyy(po.created_at) : '—'}`, SMALL);
  pdf.paragraph(`Status: ${title(po.status)}`, SMALL);
  pdf.spacer(10);
  pdf.paragraph('Supplier', { ...SMALL, bold: true });
  pdf.paragraph(c.flat(po.supplier_name || '—'), SMALL);
  pdf.spacer(12);

  const num = (text) => ({ text, align: 'right' });
  let total = 0;
  c.listTable(pdf, {
    widths: [26, 70, 16, 28, 28].map((w) => w * mm),
    head: ['Part No.', 'Description', num('Qty'), num('Unit Cost'), num('Total')],
    rows: po.items.map((it) => {
      total += Number(it.subtotal);
      return [
        c.flat(it.product_part_number || '—'), c.flat(it.product_name || it.product_id), num(String(it.quantity)),
        num(c.money(Number(it.unit_cost))), num(c.money(Number(it.subtotal))),
      ];
    }),
  });
  pdf.spacer(6);
  pdf.paragraph(`TOTAL: KES ${c.money(total)}`, { ...SMALL, bold: true, align: 'right' });
  if (po.notes) {
    pdf.spacer(10);
    pdf.paragraph([{ text: 'Notes:', bold: true }, { text: ` ${c.flat(po.notes)}` }], SMALL);
  }
  pdf.spacer(20);
  pdf.paragraph('Authorised by: ________________________________', SMALL);
  pdf.spacer(8);
  pdf.paragraph('Signature and date: ________________________________', SMALL);
  return pdf.end();
}

// A sheet with a title, a navy heading row and a bold-label helper.
function sheet(name, heading) {
  const wb = workbook();
  const ws = wb.addWorksheet(name);
  const put = (row, column, value, style = {}) => {
    const cell = ws.getCell(row, column);
    if (value !== undefined && value !== null) cell.value = value;
    Object.assign(cell, style);
  };
  put(1, 1, heading, { font: font({ bold: true, size: 14, color: NAVY_HEX }) });
  const head = (row, headers) => headers.forEach((h, i) => put(row, i + 1, h,
    { font: font({ bold: true, color: 'FFFFFF' }), fill: solid(NAVY_HEX) }));
  const widths = (list) => list.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return { wb, put, head, widths };
}
const navyBold = { font: font({ bold: true, color: NAVY_HEX }) };
const bold = { font: font({ bold: true }) };

async function orderExcel(po) {
  const { wb, put, head, widths } = sheet('Purchase Order', 'PRINTEX ENGINEERS — PURCHASE ORDER');
  const facts = [
    ['PO Number:', po.purchase_number], ['Date:', po.created_at ? po.created_at.slice(0, 10) : '—'],
    ['Supplier:', po.supplier_name || '—'], ['Status:', title(po.status)],
  ];
  facts.forEach(([label, value], i) => { put(3 + i, 1, label, navyBold); put(3 + i, 2, value); });
  head(8, ['#', 'Part No.', 'Description', 'Qty', 'Unit Cost (KES)', 'Line Total (KES)']);
  let r = 9;
  let total = 0;
  po.items.forEach((it, i) => {
    total += Number(it.subtotal);
    [i + 1, it.product_part_number || '—', it.product_name || it.product_id, it.quantity,
      Number(it.unit_cost), Number(it.subtotal)].forEach((value, n) => put(r, n + 1, value));
    r += 1;
  });
  put(r, 5, 'TOTAL', navyBold);
  put(r, 6, total, navyBold);
  if (po.notes) {
    r += 2;
    put(r, 1, 'Notes:', navyBold);
    put(r, 2, po.notes);
  }
  widths([4, 18, 42, 8, 18, 18]);
  return save(wb);
}

const usd = (cents) => (cents === null || cents === undefined ? '—' : `$${c.money(cents / 100)}`);

async function taggedPdf(supplier, parts) {
  const pdf = companyPdf(`Parts tagged with ${supplier.name}`, 'PARTS TAGGED TO SUPPLIER');
  pdf.paragraph([{ text: 'Supplier: ' }, { text: c.flat(supplier.name), bold: true }], SMALL);
  if (supplier.contact_person) pdf.paragraph(`Contact: ${c.flat(supplier.contact_person)}`, SMALL);
  pdf.spacer(12);
  c.listTable(pdf, {
    widths: [30, 70, 35, 35].map((w) => w * mm),
    head: ['Part No.', 'Name', 'SKU', 'Buying Price (USD)'],
    rows: parts.map((p) => [c.flat(p.part_number) || '—', c.flat(p.name), c.flat(p.sku) || '—', usd(p.price_usd)]),
  });
  pdf.spacer(6);
  pdf.paragraph(`Total parts: ${parts.length}`, SMALL);
  return pdf.end();
}

async function historyPdf(supplier, rows) {
  const pdf = companyPdf(`Purchase history — ${supplier.name}`, 'PARTS ACTUALLY BOUGHT FROM SUPPLIER');
  pdf.paragraph([{ text: 'Supplier: ' }, { text: c.flat(supplier.name), bold: true }], SMALL);
  if (supplier.contact_person) pdf.paragraph(`Contact: ${c.flat(supplier.contact_person)}`, SMALL);
  pdf.paragraph('Received purchase orders only — draft/cancelled orders excluded.', SMALL);
  pdf.spacer(12);
  let total = 0;
  c.listTable(pdf, {
    widths: [25, 50, 25, 22, 30, 22].map((w) => w * mm),
    head: ['Part No.', 'Name', 'SKU', 'Qty Bought', 'Total Spent (KES)', 'Last Bought'],
    rows: rows.map((x) => {
      total += x.total_spent_kes;
      return [c.flat(x.part_number) || '—', c.flat(x.name), c.flat(x.sku) || '—', String(x.total_quantity),
        c.kes(x.total_spent_kes), x.last_purchased_at ? x.last_purchased_at.slice(0, 10) : '—'];
    }),
  });
  pdf.spacer(8);
  pdf.paragraph(`Total parts: ${rows.length}`, SMALL);
  pdf.paragraph(`Total spent: KES ${c.money(total / 100)}`, { ...SMALL, bold: true });
  return pdf.end();
}

async function historyExcel(supplier, rows) {
  const { wb, put, head, widths } = sheet('Purchase History', 'PRINTEX ENGINEERS — SUPPLIER PURCHASE HISTORY');
  put(3, 1, 'Supplier:', navyBold);
  put(3, 2, supplier.name);
  put(4, 1, 'Received purchase orders only — draft/cancelled orders excluded.');
  head(6, ['#', 'Part No.', 'Name', 'SKU', 'Qty Bought', 'Total Spent (KES)', 'Last Bought']);
  let r = 7;
  let total = 0;
  rows.forEach((x, i) => {
    total += x.total_spent_kes;
    [i + 1, x.part_number || '—', x.name, x.sku || '—', x.total_quantity, x.total_spent_kes / 100,
      x.last_purchased_at ? x.last_purchased_at.slice(0, 10) : '—'].forEach((value, n) => put(r, n + 1, value));
    r += 1;
  });
  r += 1;
  put(r, 5, 'Total:', bold);
  put(r, 6, total / 100, bold);
  widths([4, 18, 42, 18, 14, 20, 14]);
  return save(wb);
}

async function taggedExcel(supplier, parts) {
  const { wb, put, head, widths } = sheet('Tagged Parts', 'PRINTEX ENGINEERS — SUPPLIER TAGGED PARTS');
  put(3, 1, 'Supplier:', navyBold);
  put(3, 2, supplier.name);
  head(5, ['#', 'Part No.', 'Name', 'SKU', 'Buying Price (USD)']);
  parts.forEach((p, i) => {
    [i + 1, p.part_number || '—', p.name, p.sku || '—', p.price_usd === null ? null : p.price_usd / 100]
      .forEach((value, n) => put(6 + i, n + 1, value));
  });
  widths([4, 18, 42, 18, 20]);
  return save(wb);
}

module.exports = { orderPdf, orderExcel, taggedPdf, taggedExcel, historyPdf, historyExcel };
