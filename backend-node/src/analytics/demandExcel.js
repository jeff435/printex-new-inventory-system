'use strict';
// The customer demand workbook (render_demand_excel in analytics/demand_reports.py).
const { workbook, save, solid, font, thin, letter, formula } = require('../lib/xlsx');
const { addCharts, series } = require('../lib/xlsxCharts');
const py = require('../lib/py');
const { title } = require('./demand');

const INK = '14151A';
const ORANGE = 'FF3D00';
const TINT = 'FFE3D9'; // top sellers
const BLUE_TINT = 'E3ECFE'; // parts several companies buy
const GREY = 'F5F6F8';
const TOTAL = 'E5E7EB';
const MUTED = '6B7078';
const KES = '#,##0';
const KES2 = '#,##0.00';
const UNITS = '#,##0.##';
const BORDER = thin('E6E8EB');

const stamp = () => {
  const now = new Date();
  return `${py.dayMonthYear(now)} ${py.clock(now)} UTC`;
};

function heading(ws, text, meta, width) {
  ws.getCell('A1').value = 'PRINTEX ENGINEERS';
  ws.getCell('A1').font = font({ bold: true, size: 16, color: INK });
  ws.getCell('A2').value = text;
  ws.getCell('A2').font = font({ bold: true, size: 12, color: ORANGE });
  ws.getCell('A3').value = `${meta.scope_label} · ${meta.period_label} · generated ${stamp()}`;
  ws.getCell('A3').font = font({ size: 9, color: MUTED });
  for (const r of [1, 2, 3]) ws.mergeCells(r, 1, r, Math.max(2, width));
}

function headRow(ws, row, labels, columnWidths) {
  labels.forEach((text, i) => {
    const cell = ws.getCell(row, i + 1);
    cell.value = text;
    cell.fill = solid(INK);
    cell.font = font({ bold: true, color: 'FFFFFF', size: 10 });
    cell.border = BORDER;
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  ws.getRow(row).height = 30;
  if (columnWidths) columnWidths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
}

function paint(ws, row, columns, color, bold = false) {
  for (let c = 1; c <= columns; c += 1) {
    const cell = ws.getCell(row, c);
    cell.border = BORDER;
    cell.alignment = { vertical: 'top', wrapText: true, horizontal: cell.alignment?.horizontal };
    if (color) cell.fill = solid(color);
    if (bold) cell.font = font({ bold: true, color: INK });
  }
}

const put = (ws, row, column, value, numFmt) => {
  const cell = ws.getCell(row, column);
  if (value !== null && value !== undefined && value !== '') cell.value = value;
  if (numFmt) cell.numFmt = numFmt;
  return cell;
};
const sumColumn = (ws, row, column, last, numFmt) => put(ws, row, column,
  formula(`=SUM(${letter(column)}6:${letter(column)}${last})`), numFmt);
const stripe = (i) => (i % 2 === 0 ? GREY : null);

async function render(data, meta) {
  const wb = workbook();
  const { all, totals: t } = data;
  const charts = [];
  const chart = (sheet, anchor, options) => charts.push({ sheet, anchor, axesShown: true, ...options });
  const addSheet = (name) => wb.addWorksheet(name);

  // ── 1. Summary
  let ws = addSheet('Summary');
  heading(ws, 'Customer demand — who buys what', meta, 4);
  [34, 26, 14, 60].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  const measures = [
    ['Companies', t.customers], ['Invoices counted', t.invoices], ['Part units quoted', t.part_units],
    ['Different parts', t.distinct_parts], ['Part families', t.families], ['Parts value (KSh)', t.parts_value, KES2],
    ['Services value (KSh)', t.services_value, KES2], ['Service hours', t.service_hours],
    ['Total quoted (KSh)', t.total_value, KES2],
  ];
  headRow(ws, 5, ['Measure', 'Value']);
  measures.forEach(([label, value, numFmt], n) => {
    const i = 6 + n;
    put(ws, i, 1, label);
    put(ws, i, 2, value, numFmt);
    paint(ws, i, 2, stripe(i));
    ws.getCell(i, 2).alignment = { horizontal: 'right' };
  });
  const r = 6 + measures.length + 1;
  put(ws, r, 1, 'What stands out').font = font({ bold: true, size: 12, color: INK });
  data.insights.forEach((line, n) => {
    const j = r + 1 + n;
    put(ws, j, 1, `• ${line}`).alignment = { wrapText: true, vertical: 'top' };
    ws.mergeCells(j, 1, j, 4);
    ws.getRow(j).height = 30;
  });
  const note = r + data.insights.length + 2;
  put(ws, note, 1, 'Sheets: Part families · All parts (full list) · Companies · Company × family · By month · Machines')
    .font = font({ italic: true, color: MUTED, size: 9 });
  ws.mergeCells(note, 1, note, 4);

  // ── 2. Part families
  ws = addSheet('Part families');
  heading(ws, 'Which kind of part sells most', meta, 7);
  headRow(ws, 5, ['Rank', 'Part family', 'Units', 'Value (KSh)', 'Companies', 'Different parts', 'Biggest buyer'],
    [7, 38, 12, 16, 12, 14, 34]);
  all.families.forEach((f, n) => {
    const i = 6 + n;
    [n + 1, f.family, f.units, f.value, f.customers, f.parts, f.top_buyer || ''].forEach((v, c) => put(ws, i, c + 1, v));
    ws.getCell(i, 3).numFmt = UNITS;
    ws.getCell(i, 4).numFmt = KES;
    paint(ws, i, 7, i - 5 <= 3 ? TINT : stripe(i), i - 5 <= 3);
  });
  let last = 5 + all.families.length;
  let total = last + 1;
  put(ws, total, 2, 'Total');
  for (const col of [3, 4, 6]) sumColumn(ws, total, col, last);
  ws.getCell(total, 3).numFmt = UNITS;
  ws.getCell(total, 4).numFmt = KES;
  paint(ws, total, 7, TOTAL, true);
  ws.views = [{ state: 'frozen', ySplit: 5 }];
  ws.autoFilter = `A5:G${last}`;
  if (all.families.length) {
    const to = Math.min(last, 15);
    chart('Part families', 'I5', {
      type: 'bar', barDir: 'bar', style: 10, title: 'Value by part family (KSh)', legend: false, reverse: true,
      height: 9, width: 20,
      series: series('Part families', { minCol: 4, minRow: 5, maxRow: to }, { col: 2, minRow: 6, maxRow: to }),
    });
  }

  // ── 3. All parts
  ws = addSheet('All parts');
  heading(ws, `Every part quoted — ${all.parts.length} parts, highest value first`, meta, 10);
  put(ws, 4, 1, 'Highlighted orange = top 10 by value · blue = bought by 2 or more companies')
    .font = font({ italic: true, size: 9, color: MUTED });
  headRow(ws, 5, ['Rank', 'Part number', 'Part / description', 'Part family', 'Machine', 'Units', 'Value (KSh)',
    'Companies', 'Invoices', 'Bought by'], [7, 20, 52, 28, 14, 10, 15, 11, 10, 60]);
  all.parts.forEach((p, n) => {
    const i = 6 + n;
    [n + 1, p.part_number || '', p.label, p.family, p.machine || '', p.units, p.value, p.customers, p.invoices,
      p.all_buyers.join(', ')].forEach((v, c) => put(ws, i, c + 1, v));
    ws.getCell(i, 6).numFmt = UNITS;
    ws.getCell(i, 7).numFmt = KES;
    const color = i - 5 <= 10 ? TINT : p.customers >= 2 ? BLUE_TINT : stripe(i);
    paint(ws, i, 10, color, i - 5 <= 3);
  });
  last = 5 + all.parts.length;
  put(ws, last + 1, 3, 'Total');
  for (const col of [6, 7]) sumColumn(ws, last + 1, col, last);
  ws.getCell(last + 1, 6).numFmt = UNITS;
  ws.getCell(last + 1, 7).numFmt = KES;
  paint(ws, last + 1, 10, TOTAL, true);
  ws.views = [{ state: 'frozen', ySplit: 5 }];
  ws.autoFilter = `A5:J${last}`;
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '5:5' };

  // ── 4. Companies
  ws = addSheet('Companies');
  heading(ws, 'Which companies buy the most', meta, 11);
  headRow(ws, 5, ['Rank', 'Company', 'Invoices', 'Part units', 'Parts (KSh)', 'Services (KSh)', 'Total (KSh)', 'Share %',
    'Last invoice', 'Buys mostly', 'Could offer'], [7, 34, 10, 11, 15, 15, 16, 10, 13, 52, 52]);
  all.customers.forEach((c, n) => {
    const i = 6 + n;
    [n + 1, c.customer, c.invoices, c.units, c.parts_value, c.services_value, c.total_value, c.share_pct / 100,
      c.last_invoice || '', c.top_families.map((f) => f.family).join(', ') || 'services only', c.could_offer.join(', ')]
      .forEach((v, k) => put(ws, i, k + 1, v));
    for (const col of [5, 6, 7]) ws.getCell(i, col).numFmt = KES;
    ws.getCell(i, 4).numFmt = UNITS;
    ws.getCell(i, 8).numFmt = '0.0%';
    paint(ws, i, 11, i - 5 <= 3 ? TINT : stripe(i), i - 5 <= 3);
  });
  last = 5 + all.customers.length;
  put(ws, last + 1, 2, 'Total');
  for (const col of [3, 4, 5, 6, 7]) sumColumn(ws, last + 1, col, last, col >= 5 ? KES : UNITS);
  paint(ws, last + 1, 11, TOTAL, true);
  ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 5 }];
  ws.autoFilter = `A5:K${last}`;
  if (all.customers.length) {
    const to = Math.min(last, 15);
    chart('Companies', `A${last + 4}`, {
      type: 'bar', barDir: 'bar', style: 10, grouping: 'stacked', overlap: 100, reverse: true, height: 10, width: 22,
      title: 'Top companies — parts and services (KSh)',
      series: series('Companies', { minCol: 5, maxCol: 6, minRow: 5, maxRow: to }, { col: 2, minRow: 6, maxRow: to }),
    });
  }

  // ── 5. Company x family
  ws = addSheet('Company × family');
  const fams = all.grid.families;
  heading(ws, 'Who buys which kind of part (value quoted, KSh)', meta, fams.length + 1);
  headRow(ws, 5, ['Company', ...fams], [34, ...fams.map(() => 16)]);
  ws.getRow(5).height = 44;
  all.grid.rows.forEach((row, n) => {
    const i = 6 + n;
    const name = put(ws, i, 1, row.customer);
    name.font = font({ bold: true, color: INK });
    name.border = BORDER;
    row.cells.forEach((cell, c) => { put(ws, i, c + 2, cell.value || null, KES).border = BORDER; });
  });
  if (all.grid.rows.length && fams.length) {
    ws.addConditionalFormatting({
      ref: `B6:${letter(fams.length + 1)}${5 + all.grid.rows.length}`,
      rules: [{
        type: 'colorScale', priority: 1, cfvo: [{ type: 'num', value: 0 }, { type: 'max' }],
        color: [{ argb: 'FFFFFFFF' }, { argb: `FF${ORANGE}` }],
      }],
    });
  }
  ws.views = [{ state: 'frozen', xSplit: 1, ySplit: 5 }];

  // ── 5b. Company by company: every part and service each one bought
  const buying = data.company_buying || [];
  ws = addSheet('Company by company');
  heading(ws, 'What each company buys — most to least', meta, 10);
  headRow(ws, 5, ['Company', 'Type', 'Item', 'Part number', 'Part family', 'Units / hours', 'Value (KSh)',
    'Times quoted', 'Last quoted', 'Buys'], [30, 10, 46, 16, 28, 12, 15, 11, 13, 14]);
  let row = 6;
  for (const co of buying) {
    put(ws, row, 1, title(co.customer) + (co.unnamed ? '  (no company name on the invoice)' : ''));
    put(ws, row, 3, `${co.invoices} invoice(s), ${co.first_date || '-'} to ${co.last_date || '-'}`);
    put(ws, row, 7, co.total_value, KES);
    paint(ws, row, 10, TINT, true);
    row += 1;
    const n = co.parts.length;
    co.parts.forEach((p, k) => {
      const tag = n > 1 && k === 0 ? 'MOST' : n > 1 && k === n - 1 ? 'LEAST' : '';
      [title(co.customer), 'Part', p.label, p.part_number || '', p.family, p.units, p.value, p.times, p.last || '', tag]
        .forEach((v, c) => put(ws, row, c + 1, v));
      ws.getCell(row, 6).numFmt = UNITS;
      ws.getCell(row, 7).numFmt = KES;
      paint(ws, row, 10, tag === 'MOST' ? 'FFF3EE' : tag === 'LEAST' ? BLUE_TINT : null, !!tag);
      row += 1;
    });
    for (const s of co.services) {
      [title(co.customer), 'Service', s.label, '', '', s.hours, s.value, s.times, s.last || '', '']
        .forEach((v, c) => put(ws, row, c + 1, v));
      ws.getCell(row, 6).numFmt = UNITS;
      ws.getCell(row, 7).numFmt = KES;
      paint(ws, row, 10, GREY);
      row += 1;
    }
  }
  ws.views = [{ state: 'frozen', ySplit: 5 }];
  ws.autoFilter = `A5:J${Math.max(row - 1, 6)}`;

  ws = addSheet('Invoices by company');
  heading(ws, 'Proforma invoices and dates, by company', meta, 5);
  headRow(ws, 5, ['Company', 'Invoice no.', 'Date', 'Status', 'Invoices (company)'], [34, 18, 14, 14, 18]);
  row = 6;
  for (const co of buying) {
    for (const inv of co.invoice_list) {
      [title(co.customer), inv.pi_number || '', inv.date || '', title(inv.status || ''), co.invoices]
        .forEach((v, c) => put(ws, row, c + 1, v));
      paint(ws, row, 5, stripe(row));
      row += 1;
    }
  }
  ws.views = [{ state: 'frozen', ySplit: 5 }];
  ws.autoFilter = `A5:E${Math.max(row - 1, 6)}`;

  // ── 6. By month
  ws = addSheet('By month');
  heading(ws, 'Quoted value over time', meta, 5);
  headRow(ws, 5, ['Month', 'Parts (KSh)', 'Services (KSh)', 'Total (KSh)', 'Invoices'], [14, 16, 16, 16, 10]);
  data.monthly.forEach((m, n) => {
    const i = 6 + n;
    put(ws, i, 1, m.month);
    put(ws, i, 2, m.parts_value, KES);
    put(ws, i, 3, m.services_value, KES);
    put(ws, i, 4, formula(`=B${i}+C${i}`), KES);
    put(ws, i, 5, m.invoices);
    paint(ws, i, 5, stripe(i));
  });
  last = 5 + data.monthly.length;
  if (last >= 6) {
    chart('By month', 'G5', {
      type: 'line', style: 12, title: 'Quoted value by month (KSh)', height: 9, width: 20,
      series: series('By month', { minCol: 2, maxCol: 3, minRow: 5, maxRow: last }, { col: 1, minRow: 6, maxRow: last }),
    });
  }

  // ── 7. Machines
  ws = addSheet('Machines');
  heading(ws, 'Which machines need parts', meta, 4);
  headRow(ws, 5, ['Machine', 'Units', 'Value (KSh)', 'Companies'], [18, 12, 16, 12]);
  data.machines.forEach((m, n) => {
    const i = 6 + n;
    [m.machine, m.units, m.value, m.customers].forEach((v, c) => put(ws, i, c + 1, v));
    ws.getCell(i, 3).numFmt = KES;
    paint(ws, i, 4, i === 6 ? TINT : stripe(i), i === 6);
  });

  for (const sheet of wb.worksheets) {
    sheet.views = [{ ...(sheet.views[0] || {}), showGridLines: false }];
    sheet.properties.tabColor = { argb: `FF${['All parts', 'Summary'].includes(sheet.name) ? ORANGE : INK}` };
  }
  return addCharts(await save(wb), charts);
}

// One company on its own (render_company_excel in analytics/demand_reports.py).
async function renderCompany(co, meta) {
  const wb = workbook();
  const name = title(co.customer);
  let ws = wb.addWorksheet('Parts bought');
  heading(ws, `${name} — what it buys, most to least`, meta, 8);
  const top = co.most_bought;
  const low = co.least_bought;
  let summary = top ? `Buys most: ${top.label} (${py.grouped(top.units, 0)} units)` : 'Services only';
  if (low) summary += `   ·   Buys least: ${low.label} (${py.grouped(low.units, 0)} units)`;
  put(ws, 4, 1, summary).font = font({ bold: true, color: INK });
  ws.mergeCells(4, 1, 4, 8);
  headRow(ws, 5, ['Rank', 'Part bought', 'Part number', 'Part family', 'Units', 'Value (KSh)', 'Times quoted', 'Last quoted', 'Buys'],
    [7, 46, 16, 28, 10, 15, 12, 14, 12]);
  const n = co.parts.length;
  co.parts.forEach((p, k) => {
    const i = 6 + k;
    const tag = n > 1 && k === 0 ? 'MOST' : n > 1 && k === n - 1 ? 'LEAST' : '';
    [k + 1, p.label, p.part_number || '', p.family, p.units, p.value, p.times, p.last || '', tag].forEach((v, c) => put(ws, i, c + 1, v));
    ws.getCell(i, 5).numFmt = UNITS;
    ws.getCell(i, 6).numFmt = KES;
    paint(ws, i, 9, tag === 'MOST' ? 'FFF3EE' : tag === 'LEAST' ? BLUE_TINT : null, !!tag);
  });
  if (n) {
    const end = 5 + n;
    put(ws, end + 1, 2, 'Total').font = font({ bold: true });
    put(ws, end + 1, 5, formula(`=SUM(E6:E${end})`), UNITS);
    put(ws, end + 1, 6, formula(`=SUM(F6:F${end})`), KES);
    ws.autoFilter = `A5:I${end}`;
  }
  ws.views = [{ state: 'frozen', ySplit: 5 }];

  ws = wb.addWorksheet('Services');
  heading(ws, `${name} — services`, meta, 6);
  headRow(ws, 5, ['Service', 'Hours', 'Value (KSh)', 'Times', 'Last'], [46, 10, 15, 10, 14]);
  co.services.forEach((s, k) => {
    const i = 6 + k;
    [s.label, s.hours, s.value, s.times, s.last || ''].forEach((v, c) => put(ws, i, c + 1, v));
    ws.getCell(i, 3).numFmt = KES;
    paint(ws, i, 5, stripe(i));
  });

  ws = wb.addWorksheet('Invoices');
  heading(ws, `${name} — proforma invoices`, meta, 3);
  headRow(ws, 5, ['Invoice no.', 'Date', 'Status'], [18, 14, 14]);
  co.invoice_list.forEach((inv, k) => {
    const i = 6 + k;
    [inv.pi_number || '', inv.date || '', title(inv.status || '')].forEach((v, c) => put(ws, i, c + 1, v));
    paint(ws, i, 3, stripe(i));
  });

  for (const sheet of wb.worksheets) sheet.views = [{ ...(sheet.views[0] || {}), showGridLines: false }];
  return save(wb);
}

module.exports = { render, renderCompany };
