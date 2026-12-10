'use strict';
// Daily timesheet as PDF or Excel: backend/app/payroll/timesheet.py
const { createPdf, mm } = require('../lib/pdf');
const xl = require('../lib/xlsx');
const { daysIn, dayHours, sheetTotals, LONG_DAY } = require('./calc');
const { monthLabel, g, DRAFT, GRID, INK } = require('./exports');

const STATUS = { P: 'Present', L: 'Leave', A: 'Absent' };
const SUNDAY = '#e9eaee';
const AWAY = { L: '#ffeccc', A: '#ffd6d6' };
const SUMMARY = [['days', 'Days'], ['sundays', 'Sundays'], ['leave', 'Leave'], ['absent', 'Absent'],
  ['regular', 'Regular hrs'], ['overtime', 'Overtime'], ['total', 'Total hrs']];

const ruleText = (normal, rest) => `Normal day ${g(normal)} hrs · ${g(rest)} hr break on days over ${LONG_DAY} hrs · all Sunday hours are overtime`;

// A page for each person; for the whole month, a summary page first.
async function renderPdf(rows, period, draft, normal, rest, summary) {
  const pdf = createPdf({
    size: 'A4', title: `Timesheet - ${monthLabel(period)}`,
    margins: { left: 9 * mm, right: 9 * mm, top: 9 * mm, bottom: 8 * mm },
  });
  const cell = { size: 8, leading: 10.5 };
  const mid = { align: 'center' };
  const head = { size: 7.5, leading: 9, bold: true, color: '#ffffff', align: 'center' };
  const bold = { ...mid, bold: true };
  const title = { size: 14, leading: 18, bold: true };
  const note = { size: 8.5, leading: 12 };
  const draftRuns = draft ? [{ text: ' · ' }, { text: DRAFT, bold: true }] : [];
  const pad = { left: 3, right: 3, top: 2, bottom: 2 };
  const num = (v) => (v ? g(v) : '-');

  if (summary) {
    const data = [[{ text: 'Name', bold: true, color: '#ffffff' }, ...SUMMARY.map(([, label]) => ({ text: label, ...head }))],
      ...rows.map((r) => {
        const t = sheetTotals(r.timesheet, period, normal, rest);
        return [{ text: r.name }, ...SUMMARY.map(([k]) => ({ text: num(t[k]), ...mid }))];
      })];
    pdf.paragraph('Printex Engineers - Timesheet summary', title);
    pdf.paragraph([{ text: `${monthLabel(period)} · ${rows.length} people` }, ...draftRuns], note);
    pdf.paragraph(ruleText(normal, rest), note);
    pdf.spacer(8);
    pdf.table({
      widths: [46 * mm, ...SUMMARY.map(() => (pdf.width - 46 * mm) / SUMMARY.length)],
      rows: data, heights: [null, ...rows.map(() => 8 * mm)], header: 1, style: cell, pad, grid: GRID,
      fills: [{ from: [0, 0], to: [-1, 0], color: INK }],
    });
    pdf.pageBreak();
  }

  const fixed = [11, 11, 16, 16, 16, 17, 14].map((w) => w * mm);
  const widths = [...fixed, pdf.width - fixed.reduce((a, b) => a + b, 0)];
  rows.forEach((r, i) => {
    const t = sheetTotals(r.timesheet, period, normal, rest);
    const data = [[...['Date', 'Day', 'Time in', 'Time out', 'Regular hrs', 'Overtime', 'Total'].map((x) => ({ text: x, ...head })),
      { text: 'Work done', bold: true, color: '#ffffff' }]];
    const fills = [{ from: [0, 0], to: [-1, 0], color: INK }];
    const spans = [];
    const heights = [9 * mm];
    daysIn(period).forEach((d, index) => {
      const n = index + 1;
      const c = r.timesheet[String(d.day)] || {};
      const mark = c.m;
      const line = [{ text: String(d.day), ...mid }, { text: d.weekday, ...mid }];
      if (AWAY[mark]) {
        line.push({ text: mark === 'L' ? 'ON LEAVE' : 'ABSENT', ...bold }, '', '', '', '');
        spans.push({ from: [2, n], to: [6, n] });
        fills.push({ from: [2, n], to: [6, n], color: AWAY[mark] });
      } else {
        const hours = dayHours(c, d.sunday, normal, rest);
        line.push({ text: c.in || '', ...mid }, { text: c.out || '', ...mid });
        if (hours) line.push({ text: num(hours.regular), ...mid }, { text: num(hours.overtime), ...mid }, { text: g(hours.total), ...bold });
        else line.push('', '', { text: mark === 'P' ? 'present' : '', ...mid });
      }
      if (d.sunday) {
        fills.push({ from: [0, n], to: [1, n], color: SUNDAY });
        if (!AWAY[mark]) fills.push({ from: [2, n], to: [-1, n], color: SUNDAY });
      }
      const text = c.w || '';
      line.push({ text, leading: 10 });
      data.push(line);
      heights.push(text.length > 50 ? null : 6.5 * mm); // long notes wrap onto more lines
    });
    data.push([{ text: 'TOTAL', ...bold }, '', '', '', { text: g(t.regular), ...bold }, { text: g(t.overtime), ...bold }, { text: g(t.total), ...bold }, '']);
    heights.push(7.5 * mm);
    spans.push({ from: [0, -1], to: [3, -1] });
    fills.push({ from: [0, -1], to: [-1, -1], color: '#e4f9ef' });

    if (i) pdf.pageBreak();
    const phone = r.phone ? ` · ${r.phone}` : '';
    pdf.paragraph('Printex Engineers - Timesheet', title);
    pdf.paragraph([{ text: r.name, bold: true }, { text: `${phone} · ${monthLabel(period)}` }, ...draftRuns], note);
    pdf.paragraph(ruleText(normal, rest), note);
    pdf.spacer(5);
    pdf.table({ widths, rows: data, heights, header: 1, style: cell, pad, grid: GRID, fills, spans });
    pdf.spacer(5);
    pdf.paragraph([{ text: 'Days worked: ' }, { text: String(t.days), bold: true }, { text: ' · Sundays: ' }, { text: String(t.sundays), bold: true },
      { text: ' · Leave: ' }, { text: String(t.leave), bold: true }, { text: ' · Absent: ' }, { text: String(t.absent), bold: true }], note);
    pdf.spacer(9);
    pdf.paragraph('Employee: ______________________      Supervisor: ______________________      Date: ______________', note);
  });
  return pdf.end();
}

// ── Excel ────────────────────────────────────────────────────────────────────
const border = xl.thin('BFBFBF');

function tabName(name, used) {
  const clean = name.replace(/[[\]:*?/\\']/g, ' ').trim().slice(0, 28) || 'Person';
  let tab = clean;
  for (let n = 2; used.has(tab.toLowerCase()); n += 1) tab = `${clean} ${n}`;
  used.add(tab.toLowerCase());
  return tab;
}

function headRow(ws, row, labels) {
  labels.forEach((label, i) => {
    const c = ws.getCell(row, i + 1);
    c.value = label;
    c.font = xl.font({ bold: true, color: 'FFFFFF' });
    c.fill = xl.solid('14151A');
    c.border = border;
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
}

const page = (rowsToRepeat) => ({
  paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
  margins: { left: 0.35, right: 0.35, top: 1, bottom: 1, header: 0.5, footer: 0.5 },
  printTitlesRow: rowsToRepeat,
});

// One person's month with live formulas. Returns the row of the totals.
function personSheet(ws, r, period, draft, normal, rest) {
  ws.getCell('A1').value = `Printex Engineers - Timesheet, ${monthLabel(period)}${draft ? ` - ${DRAFT}` : ''}`;
  ws.getCell('A1').font = xl.font({ size: 13, bold: true });
  ws.getCell('A2').value = r.name;
  ws.getCell('A2').font = xl.font({ size: 12, bold: true });
  ws.getCell('A3').value = 'Normal day (hrs)';
  ws.getCell('C3').value = normal;
  ws.getCell('D3').value = 'Break (hrs)';
  ws.getCell('F3').value = rest;
  ws.getCell('C3').font = xl.font({ bold: true });
  ws.getCell('F3').font = xl.font({ bold: true });
  headRow(ws, 4, ['Date', 'Day', 'Status', 'Time in', 'Time out', 'Regular hrs', 'Overtime', 'Total hrs', 'Work done']);

  const days = daysIn(period);
  const first = 5;
  const last = 4 + days.length;
  days.forEach((d, index) => {
    const n = first + index;
    const c = r.timesheet[String(d.day)] || {};
    // Excel stores a time of day as a fraction of a day.
    const clock = (key) => (c[key] ? c[key].split(':').reduce((acc, x) => acc * 60 + Number(x), 0) / 1440 : null);
    const span = `MOD(E${n}-D${n},1)*24`;
    const extra = c.in && c.out ? null : c.h;
    const total = `IF(AND(ISNUMBER(D${n}),ISNUMBER(E${n})),ROUND(IF(${span}>${LONG_DAY},MAX(0,${span}-$F$3),${span}),2),${extra ? `${g(extra)})` : '"")'}`;
    const regular = `IF(ISNUMBER(H${n}),IF(OR(B${n}="Sun",NOT(ISNUMBER(D${n}))),0,MIN(H${n},$C$3)),"")`;
    const values = [d.date, d.weekday, STATUS[c.m] || null, clock('in'), clock('out'),
      { formula: regular }, { formula: `IF(ISNUMBER(H${n}),H${n}-F${n},"")` }, { formula: total }, c.w || null];
    values.forEach((value, i) => {
      const cell = ws.getCell(n, i + 1);
      cell.value = value;
      cell.border = border;
      const work = i === 8;
      cell.alignment = { horizontal: work ? 'left' : 'center', vertical: 'middle', wrapText: work, indent: work ? 1 : 0 };
      if (d.sunday) cell.fill = xl.solid('E9EAEE');
    });
    ws.getCell(n, 1).numFmt = 'd mmm';
    ws.getCell(n, 4).numFmt = 'hh:mm';
    ws.getCell(n, 5).numFmt = 'hh:mm';
    ws.getRow(n).height = (c.w || '').length <= 60 ? 20 : 34;
    ws.getCell(n, 3).dataValidation = { type: 'list', formulae: ['"Present,Leave,Absent"'], allowBlank: true };
  });
  ws.addConditionalFormatting({
    ref: `C${first}:C${last}`,
    rules: [['Leave', 'FFECCC'], ['Absent', 'FFD6D6']].map(([word, colour], i) => ({
      type: 'expression', priority: i + 1, formulae: [`C${first}="${word}"`], style: { fill: xl.solid(colour) },
    })),
  });

  const totalRow = last + 1;
  ws.getCell(totalRow, 1).value = 'TOTAL';
  for (const [col, l] of [[6, 'F'], [7, 'G'], [8, 'H']]) ws.getCell(totalRow, col).value = { formula: `SUM(${l}${first}:${l}${last})` };
  for (let col = 1; col <= 9; col += 1) {
    const c = ws.getCell(totalRow, col);
    c.font = xl.font({ bold: true });
    c.fill = xl.solid('E4F9EF');
    c.border = border;
    c.alignment = { horizontal: 'center', vertical: 'middle' };
  }
  ws.getRow(totalRow).height = 22;
  const status = `C${first}:C${last}`;
  const dayCol = `B${first}:B${last}`;
  const counts = [['Days worked', `COUNTIFS(${status},"Present",${dayCol},"<>Sun")`],
    ['Sundays worked', `COUNTIFS(${status},"Present",${dayCol},"Sun")`],
    ['Days on leave', `COUNTIF(${status},"Leave")`], ['Days absent', `COUNTIF(${status},"Absent")`]];
  counts.forEach(([label, formula], i) => {
    ws.getCell(totalRow + 2 + i, 1).value = label;
    ws.getCell(totalRow + 2 + i, 4).value = { formula };
    ws.getCell(totalRow + 2 + i, 4).font = xl.font({ bold: true });
  });
  ws.getCell(totalRow + 7, 1).value = 'Employee signature:';
  ws.getCell(totalRow + 8, 1).value = 'Supervisor signature:';
  [9, 6, 10, 10, 10, 11, 11, 10, 62].forEach((width, i) => { ws.getColumn(i + 1).width = width; });
  ws.views = [{ state: 'frozen', xSplit: 3, ySplit: 4, topLeftCell: 'D5' }];
  ws.pageSetup = page('4:4');
  return totalRow;
}

async function renderExcel(rows, period, draft, normal, rest, summary) {
  const wb = xl.workbook();
  const used = new Set(['summary']);
  const cover = summary ? wb.addWorksheet('Summary') : null;
  const made = rows.map((r) => {
    const tab = tabName(r.name, used);
    return [r, tab, personSheet(wb.addWorksheet(tab), r, period, draft, normal, rest)];
  });
  if (cover) {
    cover.getCell('A1').value = `Printex Engineers - Timesheet summary, ${monthLabel(period)}${draft ? ` - ${DRAFT}` : ''}`;
    cover.getCell('A1').font = xl.font({ size: 13, bold: true });
    headRow(cover, 3, ['Name', ...SUMMARY.map(([, label]) => label)]);
    made.forEach(([r, tab, totalRow], i) => {
      const n = 4 + i;
      const ref = `'${tab}'!`;
      const values = [r.name, ...[2, 3, 4, 5].map((k) => ({ formula: `${ref}D${totalRow + k}` })),
        ...['F', 'G', 'H'].map((c) => ({ formula: `${ref}${c}${totalRow}` }))];
      values.forEach((value, j) => {
        const cell = cover.getCell(n, j + 1);
        cell.value = value;
        cell.border = border;
        cell.alignment = { horizontal: j === 0 ? 'left' : 'center', vertical: 'middle' };
      });
      cover.getRow(n).height = 20;
    });
    cover.getColumn(1).width = 28;
    for (let c = 2; c <= 8; c += 1) cover.getColumn(c).width = 13;
    cover.pageSetup = page('3:3');
  }
  return xl.save(wb);
}

module.exports = { renderPdf, renderExcel };
