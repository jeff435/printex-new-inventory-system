'use strict';
// One line per invoice, as a spreadsheet or a printable list (register.py).
const { workbook, save, solid, font } = require('../lib/xlsx');
const { createPdf, mm, INK } = require('../lib/pdf');
const c = require('./common');

const money = (cents) => (cents || 0) / 100;
const shownDate = (inv) => {
  const d = inv.invoice_date || inv.created_at;
  return d ? c.longDate(d) : '—';
};

async function renderExcel(invoices) {
  const wb = workbook();
  const ws = wb.addWorksheet('Proforma invoices');
  const put = (row, column, value, style = {}) => {
    const cell = ws.getCell(row, column);
    cell.value = value;
    Object.assign(cell, style);
  };
  const bold = { font: font({ bold: true }) };
  const white = font({ bold: true, color: 'FFFFFF' });

  put(1, 1, 'PRINTEX ENGINEERS — PROFORMA INVOICE REGISTER', { font: font({ bold: true, size: 14, color: '14151a' }) });
  put(2, 1, `Printed ${c.printedNow()} · ${invoices.length} invoice(s)`);
  ['Invoice no.', 'Date', 'Customer', 'Status', 'Subtotal (KES)', 'Discount (KES)', 'VAT (KES)', 'Total (KES)',
    'Raised by', 'Paid on', 'Method', 'Reference'].forEach((h, i) => put(4, i + 1, h, { font: white, fill: solid('14151a') }));
  let r = 5;
  for (const inv of invoices) {
    const values = [inv.pi_number, shownDate(inv), inv.customer_name, c.statusLabel(inv.status),
      money(inv.subtotal_kes), money(inv.discount_kes), money(inv.tax_kes), money(inv.total_kes),
      inv.created_by_name || '', inv.paid_on ? c.ddmmyyyy(inv.paid_on) : '',
      inv.payment_method || '', inv.payment_reference || ''];
    const [strong, tint] = c.statusColors(inv.status);
    values.forEach((value, i) => put(r, i + 1, value, { fill: solid(tint) })); // whole row tinted by status
    Object.assign(ws.getCell(r, 4), { fill: solid(strong), font: white });
    r += 1;
  }
  put(r + 1, 7, 'TOTAL', bold);
  put(r + 1, 8, invoices.reduce((n, i) => n + money(i.total_kes), 0), bold);
  put(r + 3, 1, 'Colour key', bold);
  ['draft', 'sent', 'accepted', 'paid', 'expired', 'void'].forEach((key, n) => {
    put(r + 4 + n, 1, c.statusLabel(key), { fill: solid(c.STATUS_COLORS[key][0]), font: white });
  });
  [14, 18, 32, 12, 16, 16, 14, 16, 22, 12, 12, 20].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return save(wb);
}

async function renderPdf(invoices) {
  const pdf = createPdf({
    landscape: true,
    margins: { left: 14 * mm, right: 14 * mm, top: 14 * mm, bottom: 14 * mm },
    title: 'Proforma invoice register',
  });
  const small = { size: 8.5, leading: 11 };
  const head = (text, align = 'left') => ({ text, bold: true, color: '#ffffff', align });

  pdf.paragraph('PRINTEX ENGINEERS LIMITED', { size: 18, leading: 22, bold: true, align: 'center', spaceAfter: 12 });
  pdf.paragraph('PROFORMA INVOICE REGISTER', { size: 14, leading: 18, bold: true, spaceAfter: 6 });
  pdf.paragraph(`Printed ${c.printedNow()} · ${invoices.length} invoice(s)`, small);
  pdf.spacer(8);

  const rows = [[head('Invoice no.'), head('Date'), head('Customer'), head('Status'), head('Total (KES)', 'right'), head('Raised by')]];
  const fills = [{ from: [0, 0], to: [-1, 0], color: INK }];
  let total = 0;
  invoices.forEach((inv, i) => {
    total += inv.total_kes || 0;
    rows.push([
      inv.pi_number, shownDate(inv), inv.customer_name,
      { text: c.statusLabel(inv.status), bold: true, color: '#ffffff' },
      { text: c.kes(inv.total_kes), align: 'right' }, inv.created_by_name || '',
    ]);
    const [strong, tint] = c.statusColors(inv.status);
    fills.push({ from: [0, i + 1], to: [-1, i + 1], color: `#${tint}` });
    fills.push({ from: [3, i + 1], to: [3, i + 1], color: `#${strong}` });
  });
  if (!invoices.length) rows.push(['No proforma invoices.', '', '', '', '', '']);
  const widths = [26, 36, 78, 24, 32, 40];
  const scale = pdf.width / widths.reduce((a, b) => a + b, 0);
  pdf.table({
    widths: widths.map((w) => w * scale),
    rows,
    header: 1,
    style: small,
    grid: '#e6e8eb',
    gridWidth: 0.5,
    valign: 'top',
    fills,
  });
  pdf.spacer(6);
  pdf.paragraph(`Total quoted: KES ${c.kes(total)}`, { ...small, bold: true, align: 'right' });
  return pdf.end();
}

module.exports = { renderExcel, renderPdf };
