'use strict';
// The printed proforma invoice (proforma/pdf.py), laid out like the company's
// paper template: letterhead, client, lines, totals, then the payment details.
const { createPdf, mm, INK } = require('../lib/pdf');
const c = require('./common');

const GREEN = '#2f8f4e';
const LIGHT_GREY = '#f5f6f8';
const BORDER_GREY = '#e6e8eb';
const WHITE = '#ffffff';

// ReportLab joins typed line breaks and runs of spaces into one space.
const flat = (text) => String(text).replace(/\s+/g, ' ').trim();
const qty = (q) => (Number.isInteger(Number(q)) ? String(Number(q)) : String(q));

async function renderPdf(inv) {
  const pdf = createPdf({
    margins: { top: 16 * mm, bottom: 14 * mm, left: 16 * mm, right: 16 * mm },
    title: `Proforma Invoice ${inv.pi_number}`,
  });
  const body = { size: 10, leading: 14 };
  const small = { size: 8.5, leading: 12 };

  pdf.paragraph('PROFORMA INVOICE', { size: 16, leading: 22, bold: true, align: 'center' });
  pdf.spacer(8);

  // Company on the left, invoice number and date on the right.
  const shown = inv.invoice_date || inv.created_at;
  const meta = [
    { text: 'INVOICE NO:', bold: true }, { text: ` ${inv.pi_number}\n` },
    { text: 'Date:', bold: true }, { text: ` ${shown ? c.ddmmyyyy(shown) : '—'}` },
  ];
  if (inv.status === 'paid' || inv.status === 'converted') {
    meta.push({ text: '\nPAID', bold: true, color: '#16a34a' });
    if (inv.paid_on) meta.push({ text: ` ${c.ddmmyyyy(inv.paid_on)}`, color: '#16a34a' });
  }
  pdf.table({
    widths: [110 * mm, 64 * mm],
    rows: [[
      {
        blocks: [
          { text: c.COMPANY_NAME, size: 12, leading: 15, bold: true },
          ...c.COMPANY_ADDRESS_LINES.map((line) => ({ text: line, size: 9, leading: 12, color: '#6b7078' })),
        ],
      },
      { text: meta, size: 9.5, leading: 13, align: 'right' },
    ]],
    grid: null,
    valign: 'top',
  });
  pdf.spacer(4);
  pdf.rule({ thickness: 1.2, color: GREEN });
  pdf.spacer(10);

  pdf.paragraph('Client', { ...body, bold: true });
  for (const line of [inv.customer_name, inv.customer_phone, inv.customer_email, inv.customer_address]) {
    if (line) pdf.paragraph(flat(line), body);
  }
  pdf.spacer(12);

  // ── Line items ───────────────────────────────────────────────────────────
  const itemsTable = (items, withPartNo) => {
    const head = (text, align = 'left') => ({ text, bold: true, color: WHITE, align });
    const num = (text) => ({ text, align: 'right' });
    const rows = [[
      ...(withPartNo ? [head('Part No.')] : []),
      head('Description'), head('Quantity', 'right'), head('@', 'right'), head('Total Amount', 'right'),
    ]];
    for (const it of items) {
      rows.push([
        ...(withPartNo ? [it.part_number || '—'] : []),
        flat(it.description), num(qty(it.quantity)), num(c.kes(it.unit_price_kes)), num(c.kes(it.line_total_kes)),
      ]);
    }
    const stripes = rows.slice(1).map((_, i) => ({ from: [0, i + 1], to: [-1, i + 1], color: i % 2 ? LIGHT_GREY : WHITE }));
    pdf.table({
      widths: (withPartNo ? [26, 62, 20, 30, 32] : [88, 20, 30, 36]).map((w) => w * mm),
      rows,
      header: 1,
      style: { size: 9, leading: 11.5 },
      pad: { top: 5, bottom: 5, left: 6, right: 6 },
      grid: BORDER_GREY,
      gridWidth: 0.5,
      valign: 'top',
      fills: [{ from: [0, 0], to: [-1, 0], color: INK }, ...stripes],
    });
  };
  // The small right-hand tables under the lines.
  const sums = (rows, extra) => pdf.table({
    widths: [44 * mm, 30 * mm],
    rows: rows.map((row) => row.cells),
    heights: rows.map((row) => row.height),
    align: 'right',
    valign: 'bottom',
    grid: null,
    ...extra,
  });

  const parts = inv.items.filter((i) => (i.kind || 'PART') === 'PART');
  const services = inv.items.filter((i) => i.kind === 'SERVICE');
  const sections = [['PARTS QUOTATION', parts], ['SERVICES QUOTATION', services]].filter(([, items]) => items.length);
  const both = sections.length === 2;
  for (const [title, items] of sections) {
    const isParts = items === parts;
    if (both) {
      pdf.paragraph(title, { ...small, bold: true });
      pdf.spacer(3);
    }
    itemsTable(items, isParts);
    if (both) {
      const sub = items.reduce((n, i) => n + i.line_total_kes, 0);
      const cell = (text) => ({ text, size: 9, leading: 12, bold: true, align: 'right' });
      sums([{ cells: [cell(`${isParts ? 'PARTS' : 'SERVICES'} TOTAL`), cell(c.kes(sub))], height: 18 }]);
      pdf.spacer(8);
    }
  }
  pdf.spacer(4);

  // ── Totals ───────────────────────────────────────────────────────────────
  const line = (label, amount) => ({
    cells: [label, amount].map((text) => ({ text, size: 9.5, leading: 12, align: 'right' })), height: 18,
  });
  const totals = [];
  if (inv.discount_kes) totals.push(line(`LESS ${Number(inv.discount_pct)}% DISCOUNT`, `(${c.kes(inv.discount_kes)})`));
  totals.push(line('SUB TOTAL', c.kes(inv.subtotal_kes - inv.discount_kes)));
  totals.push(line('16% VAT', c.kes(inv.tax_kes)));
  totals.push({
    cells: ['TOTAL', c.kes(inv.total_kes)].map((text) => ({ text, size: 11.5, leading: 12, bold: true, align: 'right' })),
    height: 21,
  });
  sums(totals, { lines: [{ row: -1, width: 1, color: INK }] });
  pdf.spacer(18);

  if (inv.notes) {
    pdf.paragraph('Notes', { ...body, bold: true });
    pdf.paragraph(flat(inv.notes), body);
    pdf.spacer(12);
  }
  pdf.rule({ thickness: 0.75, color: BORDER_GREY });
  pdf.spacer(8);

  pdf.paragraph('Received by: ________________________________', small);
  pdf.spacer(8);
  pdf.paragraph('Signature and date: ________________________________', small);
  pdf.spacer(14);

  const block = (pairs) => pairs.flatMap(([k, val]) => [{ text: '\n' }, { text: `${k}:`, bold: true }, { text: ` ${val}` }]);
  pdf.paragraph([
    { text: 'ACCOUNT PAYABLE TO:', bold: true }, ...block(c.PAYMENT_DETAILS),
    { text: '\n\n' }, { text: 'OR,', bold: true }, ...block(c.PAYBILL),
    { text: '\n\n' }, { text: 'OR,', bold: true }, ...block(c.TILL),
  ], small);

  return pdf.end();
}

module.exports = { renderPdf };
