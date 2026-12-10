'use strict';
// The printable analytics reports (backend/app/analytics/pdf.py).
const { createPdf, mm } = require('../lib/pdf');
const py = require('../lib/py');
const { toKes } = require('./rate');

const NAVY = '#14151a';
const GREEN = '#2f8f4e';
const RED = '#c0392b';
const AMBER = '#b7791f';
const LIGHT_GREY = '#f5f6f8';
const BORDER_GREY = '#e6e8eb';
const MUTED = '#6b7078';

const NORMAL = { size: 10, leading: 12, color: '#000000' };
const flat = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();
const money = (x) => py.grouped(Number(x), 2);
const kes = (x) => `KES ${money(x)}`;
const printed = () => {
  const now = new Date();
  return `${py.dayMonthYear(now)} ${py.clock(now)}`;
};

function start(title, subtitle, heading) {
  const pdf = createPdf({ margins: { top: 16 * mm, bottom: 16 * mm, left: 14 * mm, right: 14 * mm }, title });
  pdf.paragraph('PRINTEX ENGINEERS', { size: 17, leading: 22, bold: true, color: NAVY, spaceAfter: 6 });
  pdf.paragraph(heading, { size: 12, leading: 12, color: GREEN, spaceAfter: 2 });
  pdf.paragraph(subtitle, { size: 9, leading: 12, color: MUTED });
  pdf.spacer(6);
  pdf.rule({ thickness: 1.2, color: GREEN });
  pdf.spacer(10);
  return pdf;
}

const cellStyle = (size) => ({ size, leading: size + 2.5, cjk: true, color: NAVY });
const head = (text, align = 'left') => ({ text, bold: true, color: '#ffffff', align });
const num = (text, extra) => ({ text, align: 'right', ...extra });

const stripes = (from, count) => Array.from({ length: count }, (_, i) => (
  { from: [0, from + i], to: [-1, from + i], color: i % 2 ? LIGHT_GREY : '#ffffff' }));

// A navy heading row over striped, ruled lines.
function grid(pdf, { widths, rows, style = cellStyle(8), pad = 4, fills }) {
  pdf.table({
    widths: widths.map((w) => w * mm),
    rows,
    header: 1,
    style,
    pad: { top: pad, bottom: pad, left: 4, right: 4 },
    grid: BORDER_GREY,
    gridWidth: 0.5,
    valign: 'top',
    fills: fills || [{ from: [0, 0], to: [-1, 0], color: NAVY }, ...stripes(1, rows.length - 1)],
  });
}

async function stockStatus(report) {
  const at = report.generated_at;
  const pdf = start('Stock Status Report',
    `Generated ${py.dayMonthYear(at)} ${at.slice(11, 16)} · ${report.total_out_of_stock} out of stock · ${report.total_low_stock} low stock`,
    'Stock Status Report');
  const showPrice = report.categories.some((c) => [...c.out_of_stock, ...c.low_stock].some((p) => p.price_kes !== null));

  const section = (label, color, key) => {
    pdf.spacer(8).paragraph(label, { size: 12, leading: 12, bold: true, color, spaceAfter: 6 });
    const headers = [head('Category'), head('Part'), head('Part No.'), head('SKU'), head('On Hand', 'right'), head('Reorder Pt', 'right')];
    if (showPrice) headers.push(head('Price (KES)', 'right'));
    const rows = [];
    for (const category of report.categories) {
      for (const p of category[key]) {
        const row = [
          flat(category.category_name),
          { text: [{ text: flat(p.name) }, ...(p.needs_pricing ? [{ text: ' (unpriced)', italic: true }] : [])] },
          flat(p.part_number || '—'), flat(p.sku), num(String(p.quantity_on_hand)), num(String(p.reorder_point)),
        ];
        if (showPrice) row.push(num(p.price_kes === null ? '—' : money(p.price_kes)));
        rows.push(row);
      }
    }
    if (!rows.length) {
      pdf.paragraph('None.', NORMAL);
      return;
    }
    grid(pdf, { widths: [26, 48, 24, 22, 17, 19, ...(showPrice ? [24] : [])], rows: [headers, ...rows] });
    pdf.spacer(10);
  };
  section('Out of Stock', RED, 'out_of_stock');
  section('Low Stock', AMBER, 'low_stock');
  return pdf.end();
}

async function summary(data, rate) {
  let period = '';
  if (data.period_start || data.period_end) {
    const from = data.period_start ? py.dayMonthYear(data.period_start) : 'the start';
    const to = data.period_end ? py.dayMonthYear(data.period_end) : 'now';
    period = ` · ${from} to ${to}`;
  }
  const pdf = start('Analytics Summary', `Generated ${printed()}${period}`, 'Analytics Summary');
  const lines = [
    ['Total parts in catalogue', data.total_parts],
    ['Low stock parts', data.low_stock_parts],
    ['Out of stock parts', data.out_of_stock_parts],
    ['Stock value at cost (USD)', `$${money(data.total_stock_cost_usd)}`],
    ...(rate.positive ? [[`Stock value at cost in KES (at ${money(rate.text)} per USD)`, kes(toKes(data.total_stock_cost_usd, rate))]] : []),
    ['Potential sales at selling price', kes(data.total_stock_value)],
    ['Stocked parts with no buying / selling price', `${data.unpriced_cost_items} / ${data.unpriced_sales_items}`],
    ['Goods received (qty)', data.goods_received_qty],
    ['Goods received (value)', kes(data.goods_received_value)],
    ['Manual stock added (qty)', data.manual_stock_added_qty],
    ['Manual stock added (value)', kes(data.manual_stock_added_value)],
    ['Sales (qty)', data.sales_qty],
    ['Sales (value)', kes(data.sales_value)],
    ['Customer returns (qty)', data.returns_qty],
    ['Customer returns (value)', kes(data.returns_value)],
    ['Damage written off (qty)', data.damage_qty],
    ['Damage written off (value)', kes(data.damage_value)],
    ['Total expenses', kes(data.total_expenses)],
    ['Total purchases value', kes(data.total_purchases_value)],
    ['Net movement (sales + damage − goods received − manual − returns)', kes(data.net_movement_value)],
    ['Pending payments — count', data.pending_payments_count],
    ['Pending payments — value', kes(data.pending_payments_value)],
  ];
  const rows = [[head('Metric'), head('Value', 'right')], ...lines.map(([a, b]) => [a, num(String(b), { bold: true })])];
  pdf.table({
    widths: [100 * mm, 70 * mm],
    rows,
    header: 1,
    style: cellStyle(9),
    pad: { top: 5, bottom: 5 },
    grid: BORDER_GREY,
    gridWidth: 0.5,
    valign: 'top',
    fills: [{ from: [0, 0], to: [-1, 0], color: NAVY }, ...stripes(1, rows.length - 1)],
  });
  return pdf.end();
}

async function goodsReceived(items) {
  const pdf = start('Goods Received Report', `New stock added this period, by part · Generated ${printed()}`, 'Goods Received Report');
  if (!items.length) {
    pdf.paragraph('No new stock recorded in this period.', NORMAL);
    return pdf.end();
  }
  const rows = items.map((r) => [
    flat(r.part_number || '—'), flat(r.product_name), flat(r.sku), num(String(r.quantity_received)),
    num(money(r.value_received)), r.last_received_at ? py.dayMonthYear(r.last_received_at) : '—',
  ]);
  grid(pdf, {
    widths: [26, 46, 24, 20, 30, 28],
    rows: [[head('Part No.'), head('Part / Description'), head('SKU'), head('Qty Added', 'right'),
      head('Value Added (KES)', 'right'), head('Last Received')], ...rows],
  });
  return pdf.end();
}

async function customerPurchases(items) {
  const pdf = start('Customer Purchases Report', 'Which customer bought which part, from paid proforma invoices',
    'Customer Purchases Report');
  if (!items.length) {
    pdf.paragraph('No completed sales recorded yet.', NORMAL);
    return pdf.end();
  }
  const rows = items.map((r) => [
    flat(r.customer_name), flat(r.part_number || '—'), flat(r.description), num(r.total_quantity),
    num(money(r.total_value_kes)), num(String(r.purchase_count)),
  ]);
  grid(pdf, {
    widths: [36, 24, 52, 18, 28, 16],
    rows: [[head('Customer'), head('Part No.'), head('Part / Description'), head('Total Qty', 'right'),
      head('Total Value (KES)', 'right'), head('Orders', 'right')], ...rows],
  });
  return pdf.end();
}

async function categoryValue(items, rate) {
  const pdf = start('Stock Value & Potential Sales', `Current stock on hand · Generated ${printed()}`,
    'Stock Value & Potential Sales by Category');
  if (!items.length) {
    pdf.paragraph('No priced stock on hand.', NORMAL);
    return pdf.end();
  }
  const inKes = (usd) => (rate.positive ? [{ text: `\nKES ${py.grouped(toKes(usd, rate), 0)}`, size: 7, color: MUTED }] : []);
  const total = { items: 0, qty: 0, usd: 0n, kes: 0n, noCost: 0, noSell: 0 };
  const cents = (x) => BigInt(x.replace('.', ''));
  const rows = items.map((r) => {
    total.items += r.line_items;
    total.qty += r.total_qty;
    total.usd += cents(r.stock_value_usd);
    total.kes += cents(r.potential_sales_kes);
    total.noCost += r.unpriced_cost_items;
    total.noSell += r.unpriced_sales_items;
    return [
      r.register_column || '', flat(r.category_name), num(String(r.line_items)), num(String(r.total_qty)),
      { text: [{ text: money(r.stock_value_usd) }, ...inKes(r.stock_value_usd)], align: 'right' },
      num(money(r.potential_sales_kes)), num(String(r.unpriced_cost_items)), num(String(r.unpriced_sales_items)),
    ];
  });
  const usd = py.centsText(total.usd);
  // (Python prints this row white on pale grey, where it cannot be read.)
  const bold = (text) => num(text, { bold: true });
  rows.push(['', { text: 'TOTAL', bold: true }, bold(String(total.items)), bold(String(total.qty)),
    { text: [{ text: money(usd), bold: true }, ...inKes(usd)], align: 'right', bold: false },
    bold(money(py.centsText(total.kes))), bold(String(total.noCost)), bold(String(total.noSell))]);
  const headers = [head('Col'), head('Category'), head('Line Items', 'right'), head('Total Qty', 'right'),
    head('Stock Value at Cost (USD)', 'right'), head('Potential Sales (KES)', 'right'),
    head('No Buying Price', 'right'), head('No Selling Price', 'right')];
  grid(pdf, {
    widths: [9, 48, 16, 16, 25, 28, 16, 16],
    rows: [headers, ...rows],
    fills: [{ from: [0, 0], to: [-1, 0], color: NAVY }, ...stripes(1, rows.length - 1),
      { from: [0, rows.length], to: [-1, rows.length], color: LIGHT_GREY }],
  });
  pdf.spacer(6);
  pdf.paragraph('Stock value at cost = quantity x buying price (USD). Potential sales = quantity x selling price (KES). '
    + (rate.positive ? `The KES figure under each cost is converted at ${money(rate.text)} KES per USD. ` : '')
    + 'Parts counted under "No Buying / Selling Price" are on the shelf but have no price recorded, so they add nothing to that column.',
  { size: 8, leading: 10, color: MUTED });
  return pdf.end();
}

module.exports = { stockStatus, summary, goodsReceived, customerPurchases, categoryValue };
