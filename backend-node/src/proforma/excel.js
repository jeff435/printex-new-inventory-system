'use strict';
// One proforma invoice as a spreadsheet (proforma/excel_export.py).
const { workbook, save, solid, font, thin } = require('../lib/xlsx');
const c = require('./common');

const NAVY = '14151A';
const GREEN = '2F8F4E';
const LIGHT_GREY = 'F5F6F8';
const money = (cents) => cents / 100;

async function renderExcel(inv) {
  const wb = workbook();
  const ws = wb.addWorksheet(inv.pi_number.slice(0, 31));
  const put = (row, column, value, style = {}) => {
    const cell = ws.getCell(row, column);
    if (value !== undefined) cell.value = value;
    Object.assign(cell, style);
    return cell;
  };
  const strongText = { font: font({ bold: true, color: NAVY }) };
  const right = { horizontal: 'right' };

  ws.mergeCells('A1:E1');
  put(1, 1, 'PRINTEX ENGINEERS — PROFORMA INVOICE', { font: font({ bold: true, size: 14, color: NAVY }) });
  const facts = [
    ['PI Number:', inv.pi_number], ['Customer:', inv.customer_name], ['Phone:', inv.customer_phone || '—'],
    ['Email:', inv.customer_email || '—'], ['Address:', inv.customer_address || '—'],
    ['Status:', c.statusLabel(inv.status)], ['Valid until:', inv.valid_until || '—'],
  ];
  if (inv.paid_on) {
    facts.push(['Paid:', [c.ddmmyyyy(inv.paid_on), inv.payment_method, inv.payment_reference].filter(Boolean).join(' · ')]);
  }
  facts.forEach(([label, value], i) => { put(3 + i, 1, label, strongText); put(3 + i, 2, value); });
  const [strong] = c.statusColors(inv.status);
  Object.assign(ws.getCell('B8'), {
    fill: solid(strong), font: font({ bold: true, color: 'FFFFFF' }), alignment: { horizontal: 'center' },
  });

  const border = thin('E6E8EB');
  const parts = inv.items.filter((i) => (i.kind || 'PART') === 'PART');
  const services = inv.items.filter((i) => i.kind === 'SERVICE');
  const headers = ['#', 'Part No.', 'Description', 'Qty', 'Unit Price (KES)', 'Line Total (KES)'];
  let r = 12;
  for (const [title, name, items] of [['PARTS QUOTATION', 'Parts', parts], ['SERVICES QUOTATION', 'Services', services]]) {
    if (!items.length) continue;
    put(r, 1, title, { font: font({ bold: true, size: 11, color: GREEN }) });
    r += 1;
    headers.forEach((head, i) => put(r, i + 1, head, {
      font: font({ bold: true, color: 'FFFFFF' }), fill: solid(NAVY), alignment: { horizontal: 'center' }, border,
    }));
    r += 1;
    items.forEach((it, n) => {
      const values = [n + 1, it.part_number || '—', it.description, Number(it.quantity),
        money(it.unit_price_kes), money(it.line_total_kes)];
      values.forEach((value, i) => {
        put(r, i + 1, value, {
          border,
          ...(r % 2 === 0 ? { fill: solid(LIGHT_GREY) } : {}),
          alignment: i >= 3 ? right : { vertical: 'top', wrapText: i === 2 },
        });
      });
      r += 1;
    });
    put(r, 5, `${name} total`, strongText);
    put(r, 6, money(items.reduce((n, i) => n + i.line_total_kes, 0)), { ...strongText, alignment: right });
    r += 2;
  }

  const totals = [['Subtotal', money(inv.subtotal_kes)]];
  if (inv.discount_kes) totals.push([`Discount (${Number(inv.discount_pct)}%)`, -money(inv.discount_kes)]);
  totals.push(['VAT (16%)', money(inv.tax_kes)], ['Total', money(inv.total_kes)]);
  for (const [label, value] of totals) {
    const isTotal = label === 'Total';
    put(r, 5, label, { font: font({ bold: isTotal, size: isTotal ? 12 : 11, color: NAVY }) });
    put(r, 6, value, { alignment: right, ...(isTotal ? { font: font({ bold: true, size: 12, color: GREEN }) } : {}) });
    r += 1;
  }

  if (inv.notes) {
    r += 1;
    put(r, 1, 'Notes:', strongText);
    r += 1;
    ws.mergeCells(r, 1, r, 6);
    put(r, 1, inv.notes);
  }

  r += 2;
  put(r, 1, 'Received by: ________________________________', { font: font({ color: NAVY }) });
  r += 2;
  put(r, 1, 'Signature and date: ________________________________', { font: font({ color: NAVY }) });
  r += 2;

  const paymentBlock = (title, pairs) => {
    if (title) put(r, 1, title, strongText);
    r += 1;
    for (const [k, val] of pairs) {
      put(r, 1, `${k}:`, strongText);
      put(r, 2, val);
      r += 1;
    }
    r += 1;
  };
  paymentBlock('ACCOUNT PAYABLE TO:', c.PAYMENT_DETAILS);
  put(r, 1, 'OR,', strongText);
  r += 1;
  paymentBlock('', c.PAYBILL);
  put(r, 1, 'OR,', strongText);
  r += 1;
  paymentBlock('', c.TILL);

  [6, 20, 46, 8, 18, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return save(wb);
}

module.exports = { renderExcel };
