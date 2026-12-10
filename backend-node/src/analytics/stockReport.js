'use strict';
// The stock lists on the Analytics page, the movement chart and their Excel /
// PDF copies (backend/app/analytics/stock_report.py). Secretaries never get prices.
//   available = max(0, on_hand - reserved); out <= 0, low <= reorder point.
const db = require('../db');
const { workbook, save, solid, font, thin, letter } = require('../lib/xlsx');
const { createPdf, mm } = require('../lib/pdf');
const py = require('../lib/py');

const STATUS_ORDER = { out_of_stock: 0, low_stock: 1, in_stock: 2 };
const STATUS_LABEL = { out_of_stock: 'Out of stock', low_stock: 'Low stock', in_stock: 'In stock' };
const FILTERS = ['all', 'attention', 'low', 'out', 'in'];
const FILTER_TITLE = {
  all: 'All parts', attention: 'Parts needing attention', low: 'Low stock parts',
  out: 'Out of stock parts', in: 'In stock parts',
};
const ROW_BG = { out_of_stock: 'FFD6D6', low_stock: 'FFF1B8', in_stock: 'D4F1DB' };
const ROW_FG = { out_of_stock: '9C0006', low_stock: '7F6000', in_stock: '006100' };
const INK = '14151A';

const matches = (status, filter) => filter === 'all'
  || (filter === 'attention' && status !== 'in_stock')
  || (filter === 'low' && status === 'low_stock')
  || (filter === 'out' && status === 'out_of_stock')
  || (filter === 'in' && status === 'in_stock');

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Every part with summed stock and its status, worst first, then by category and name.
async function buildRows(showPrice, branchId) {
  const params = branchId ? [branchId] : [];
  const found = await db.q(`SELECT p.*, inv.qty, inv.reserved, inv.rp, c.name AS category_name
    FROM products p
    LEFT OUTER JOIN (SELECT product_id AS pid,
        coalesce(sum(quantity_on_hand), 0) AS qty,
        coalesce(sum(quantity_reserved), 0) AS reserved,
        coalesce(max(reorder_point), 0) AS rp
      FROM inventory_items ${branchId ? 'WHERE branch_id = $1' : ''} GROUP BY product_id) inv ON inv.pid = p.id
    LEFT OUTER JOIN categories c ON c.id = p.category_id`, params);
  const rows = found.map((p) => {
    const qty = Number(p.qty || 0);
    const reorder = Number(p.rp || 0);
    const available = Math.max(0, qty - Number(p.reserved || 0));
    const status = available <= 0 ? 'out_of_stock' : available <= reorder ? 'low_stock' : 'in_stock';
    const price = showPrice && p.price_kes ? p.price_kes : null; // cents
    const cost = showPrice && p.buying_price_usd ? p.buying_price_usd : null;
    return {
      product_id: p.id, name: p.name, part_number: p.part_number, sku: p.sku,
      category: p.category_name ?? 'Uncategorised',
      thumbnail_url: p.thumbnail_url, short_description: p.short_description,
      quantity_on_hand: qty, reorder_point: reorder, status,
      letter: p.register_column, unit: p.unit,
      has_price: !!p.price_kes,
      has_cost: showPrice ? !!p.buying_price_usd : null,
      price_kes: price === null ? null : price / 100,
      stock_value_kes: price === null ? null : (price * qty) / 100,
      buying_price_usd: cost === null ? null : cost / 100,
      stock_cost_usd: cost === null ? null : (cost * qty) / 100,
    };
  });
  rows.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
    || compare(a.category.toLowerCase(), b.category.toLowerCase())
    || compare(a.name.toLowerCase(), b.name.toLowerCase()));
  return rows;
}

function counts(rows) {
  const c = { total: rows.length, in_stock: 0, low_stock: 0, out_of_stock: 0, units: 0 };
  for (const r of rows) {
    c[r.status] += 1;
    c.units += r.quantity_on_hand;
  }
  c.attention = c.low_stock + c.out_of_stock;
  if (rows.some((r) => r.stock_value_kes !== null || r.stock_cost_usd !== null)) {
    c.value_kes = py.pyRound(rows.reduce((n, r) => n + (r.stock_value_kes || 0), 0), 2);
    c.cost_usd = py.pyRound(rows.reduce((n, r) => n + (r.stock_cost_usd || 0), 0), 2);
  }
  return c;
}

// ── Movement trend ───────────────────────────────────────────────────────────
const RANGES = ['24h', '1m', '2m', '3m', '6m', '1y', 'ytd'];
const HOUR = 3600000;
const DAY = 24 * HOUR;
const dayMonth = (d) => `${py.two(d.getUTCDate())} ${py.MONTHS[d.getUTCMonth()]}`;

// Buckets with [start, end) in Nairobi wall-clock milliseconds.
function makeBuckets(range, now) {
  const out = [];
  const add = (start, end, label, long) => out.push({ start, end, label, long });
  const [y, m] = [now.getUTCFullYear(), now.getUTCMonth()];
  const midnight = Date.UTC(y, m, now.getUTCDate());
  if (range === '24h') {
    const top = midnight + now.getUTCHours() * HOUR;
    for (let i = 23; i >= 0; i -= 1) {
      const s = new Date(top - i * HOUR);
      add(s.getTime(), s.getTime() + HOUR, py.two(s.getUTCHours()),
        `${py.WEEKDAYS[s.getUTCDay()]} ${dayMonth(s)}, ${py.two(s.getUTCHours())}:00`);
    }
    return ['hour', out];
  }
  if (range === '1m') {
    for (let i = 29; i >= 0; i -= 1) {
      const s = new Date(midnight - i * DAY);
      add(s.getTime(), s.getTime() + DAY, String(s.getUTCDate()), `${py.WEEKDAYS[s.getUTCDay()]} ${dayMonth(s)}`);
    }
    return ['day', out];
  }
  if (range === '2m' || range === '3m') {
    const top = midnight + DAY; // end of today
    for (let i = (range === '2m' ? 9 : 13) - 1; i >= 0; i -= 1) {
      const end = top - 7 * i * DAY;
      const s = new Date(end - 7 * DAY);
      add(s.getTime(), end, dayMonth(s).replace(/^0+/, ''), `${dayMonth(s)} – ${dayMonth(new Date(end - DAY))}`);
    }
    return ['week', out];
  }
  const month = (year, index) => {
    const s = new Date(Date.UTC(year, index, 1));
    add(s.getTime(), Date.UTC(year, index + 1, 1), py.MONTHS[s.getUTCMonth()],
      `${py.MONTHS_LONG[s.getUTCMonth()]} ${s.getUTCFullYear()}`);
  };
  if (range === 'ytd') {
    for (let i = 0; i < 12; i += 1) month(y, i);
  } else {
    for (let i = (range === '6m' ? 6 : 12) - 1; i >= 0; i -= 1) month(y, m - i);
  }
  return ['month', out];
}

async function movementTrend(range, branchId) {
  const [unit, buckets] = makeBuckets(range, py.nairobi());
  const where = db.where();
  where.add('created_at >= ?', new Date(buckets[0].start - py.NAIROBI_MS).toISOString());
  if (branchId) where.add('branch_id = ?', branchId);
  for (const b of buckets) { b.received = 0; b.out = 0; }
  const moves = await db.q(`SELECT created_at, quantity_delta FROM stock_movements ${where} LIMIT 200000`, where.params);
  for (const move of moves) {
    const t = Date.parse(move.created_at) + py.NAIROBI_MS;
    const bucket = buckets.find((b) => b.start <= t && t < b.end);
    if (!bucket) continue;
    if (move.quantity_delta >= 0) bucket.received += move.quantity_delta;
    else bucket.out -= move.quantity_delta;
  }
  return {
    range,
    unit,
    received: buckets.reduce((n, b) => n + b.received, 0),
    out: buckets.reduce((n, b) => n + b.out, 0),
    buckets: buckets.map((b) => ({
      key: `${new Date(b.start).toISOString().slice(0, 19)}+03:00`,
      label: b.label, long: b.long, received: b.received, out: b.out, net: b.received - b.out,
    })),
  };
}

// ── Excel ────────────────────────────────────────────────────────────────────
const partCount = (rows) => `${rows.length} part${rows.length !== 1 ? 's' : ''}`;
const generated = () => {
  const now = py.nairobi();
  return `generated ${py.dayMonthYear(now)} ${py.clock(now)}`;
};

async function renderExcel(rows, filter, showPrice, generatedBy) {
  const wb = workbook();
  const ws = wb.addWorksheet(FILTER_TITLE[filter].slice(0, 31));
  const count = counts(rows);
  const headers = ['Status', 'Part', 'Part number', 'SKU', 'Category', 'On hand', 'Reorder at'];
  const widths = [24, 70, 34, 26, 44, 17, 19]; // same proportions as the PDF table
  if (showPrice) {
    headers.push('Price (KES)', 'Value (KES)');
    widths.push(24, 28);
  }
  const last = letter(headers.length);
  const border = thin('D0D3D8');
  const align = (column, extra) => ({ horizontal: column >= 6 ? 'right' : 'left', vertical: 'middle', ...extra });

  ws.getCell('A1').value = 'Printex Engineers — Stock report';
  ws.getCell('A1').font = font({ bold: true, size: 17, color: INK });
  ws.mergeCells(`A1:${last}1`);
  ws.getRow(1).height = 26;
  ws.getCell('A2').value = `${FILTER_TITLE[filter]} · ${partCount(rows)} · ${count.out_of_stock} out · `
    + `${count.low_stock} low · ${count.in_stock} in stock · ${generated()}${generatedBy ? ` · ${generatedBy}` : ''}`;
  ws.getCell('A2').font = font({ size: 9, color: INK });
  ws.mergeCells(`A2:${last}2`);

  const headRow = 4;
  headers.forEach((h, i) => {
    const cell = ws.getCell(headRow, i + 1);
    cell.value = h;
    cell.fill = solid(INK);
    cell.font = font({ bold: true, color: 'FFFFFF', size: 9 });
    cell.border = border;
    cell.alignment = align(i + 1);
  });
  ws.getRow(headRow).height = 20;

  let row = headRow;
  for (const r of rows) {
    row += 1;
    const line = [STATUS_LABEL[r.status], r.name, r.part_number || '—', r.sku, r.category, r.quantity_on_hand, r.reorder_point];
    if (showPrice) line.push(r.price_kes ?? '—', r.stock_value_kes ?? '—');
    line.forEach((value, i) => {
      const column = i + 1;
      const cell = ws.getCell(row, column);
      cell.value = value;
      cell.fill = solid(ROW_BG[r.status]);
      cell.border = border;
      cell.font = font({ size: 9, bold: column === 1, color: column === 1 ? ROW_FG[r.status] : INK });
      cell.alignment = align(column, { wrapText: column === 2 || column === 5 });
      if (showPrice && column >= 8 && typeof value === 'number') cell.numFmt = '#,##0.00';
    });
  }
  if (!rows.length) {
    const cell = ws.getCell(headRow + 1, 1);
    cell.value = 'No parts in this list.';
    cell.font = font({ size: 9, color: INK });
  }
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = py.pyRound(w * 0.5, 1); });
  ws.views = [{ state: 'frozen', ySplit: headRow }];
  if (rows.length) ws.autoFilter = `A${headRow}:${last}${row}`;
  // Printed like the PDF: landscape A4, one page wide, the heading on every page.
  ws.pageSetup = {
    orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0,
    printTitlesRow: `${headRow}:${headRow}`,
    margins: { left: 0.47, right: 0.47, top: 0.47, bottom: 0.47, header: 0.5, footer: 0.5 },
  };
  return save(wb);
}

// ── PDF ──────────────────────────────────────────────────────────────────────
async function renderPdf(rows, filter, showPrice) {
  const pdf = createPdf({
    landscape: true,
    margins: { left: 12 * mm, right: 12 * mm, top: 12 * mm, bottom: 12 * mm },
    title: `Stock report — ${FILTER_TITLE[filter]}`,
  });
  const ink = '#14151a';
  const cell = { size: 8, leading: 10, cjk: true, color: ink };
  const head = (text, align = 'left') => ({ text, bold: true, color: '#ffffff', align });
  const num = (text) => ({ text, align: 'right' });
  const count = counts(rows);

  pdf.paragraph('Printex Engineers — Stock report', { size: 17, leading: 20, bold: true, color: ink, spaceAfter: 6 });
  pdf.paragraph([
    { text: `${FILTER_TITLE[filter]} · ${partCount(rows)} · ` },
    { text: `${count.out_of_stock} out`, bold: true, color: '#9c0006' }, { text: ' · ' },
    { text: `${count.low_stock} low`, bold: true, color: '#7f6000' }, { text: ' · ' },
    { text: `${count.in_stock} in stock`, bold: true, color: '#006100' },
    { text: ` · ${generated()}` },
  ], { size: 9, leading: 12, cjk: true, color: ink });
  pdf.spacer(8);

  if (!rows.length) {
    pdf.paragraph('No parts in this list.', cell);
    return pdf.end();
  }
  const headers = [...['Status', 'Part', 'Part number', 'SKU', 'Category'].map((x) => head(x)),
    head('On hand', 'right'), head('Reorder at', 'right')];
  const widths = [24, 70, 34, 26, 44, 17, 19];
  if (showPrice) {
    headers.push(head('Price (KES)', 'right'), head('Value (KES)', 'right'));
    widths.push(24, 28);
  }
  const money = (x) => num(x === null ? '—' : py.grouped(x, 2));
  const flat = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();
  const lines = rows.map((r) => {
    const line = [
      { text: STATUS_LABEL[r.status], bold: true, color: `#${ROW_FG[r.status].toLowerCase()}` },
      flat(r.name), flat(r.part_number || '—'), flat(r.sku), flat(r.category),
      num(String(r.quantity_on_hand)), num(String(r.reorder_point)),
    ];
    if (showPrice) line.push(money(r.price_kes), money(r.stock_value_kes));
    return line;
  });
  const total = widths.reduce((a, b) => a + b, 0);
  pdf.table({
    widths: widths.map((w) => (w * pdf.width) / total),
    rows: [headers, ...lines],
    header: 1,
    style: cell,
    pad: { top: 3, bottom: 3 },
    grid: '#d0d3d8',
    gridWidth: 0.4,
    fills: [
      { from: [0, 0], to: [-1, 0], color: ink },
      ...rows.map((r, i) => ({ from: [0, i + 1], to: [-1, i + 1], color: `#${ROW_BG[r.status]}` })),
    ],
  });
  return pdf.end();
}

module.exports = {
  FILTERS, STATUS_LABEL, RANGES, matches, buildRows, counts, movementTrend, renderExcel, renderPdf,
};
