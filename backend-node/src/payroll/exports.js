'use strict';
// Pay sheet (PDF / Excel) and payslip: backend/app/payroll/exports.py
const { createPdf, mm, INK } = require('../lib/pdf');
const xl = require('../lib/xlsx');
const {
  EARNINGS, DEDUCTIONS, LABELS, NSSF_CEILING, PAYE_BANDS, PAYE_RELIEF, SHIF_MINIMUM, pyRound,
} = require('./calc');

const GRID = '#d0d3d8';
const SOFT = '#f5f6f8';
const TOTAL_BG = '#e4f9ef';
const COLUMNS = [...EARNINGS, 'total', ...DEDUCTIONS, 'amount_due'];
const DRAFT = 'DRAFT - not yet finalised';
const HOURS = [['days', 'Days'], ['sundays', 'Sundays'], ['leave', 'Leave'], ['absent', 'Absent'],
  ['regular', 'Regular hrs'], ['overtime', 'Overtime'], ['total', 'Total hrs']];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const monthLabel = (period) => `${MONTHS[Number(period.slice(5)) - 1]} ${period.slice(0, 4)}`;
// Python's f"{v:g}"
const g = (v) => String(Number(Number(v).toPrecision(6)));
const count = (v) => (v ? g(v) : '-');
const money = (cents, dash = true) => {
  if (dash && !cents) return '-';
  const digits = cents % 100 === 0 ? 0 : 2;
  return (cents / 100).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
};

// The sum behind each worked-out amount, written as on the pay slip.
function working(row) {
  const out = {};
  if (row.daily_rate && row.days_worked !== null) out.wages = `${g(row.days_worked)} days × ${money(row.daily_rate, false)}`;
  const ot = [];
  if (row.daily_rate && row.sundays !== null) ot.push(`${g(row.sundays)} Sun × ${money(row.daily_rate, false)} × 2`);
  if (row.ot_hours !== null) ot.push(`${g(row.ot_hours)} hrs × ${money(row.ot_rate, false)}`);
  if (ot.length) out.ot = ot.join(' + ');
  if (row.et_hours !== null) out.et = `${g(row.et_hours)} hrs × ${money(row.hour_rate, false)}`;
  if (row.fare_days !== null) out.fare = `${g(row.fare_days)} days × ${money(row.fare_rate, false)}`;
  if (row.statutory_basic) {
    const basic = money(row.statutory_basic);
    Object.assign(out, { housing_levy: `1.5% of ${basic}`, nssf: `6% of ${basic}`, shif: `2.75% of ${basic}`, paye: `on ${basic}, less 2,400 relief` });
  }
  return out;
}

// hours: [[name, timesheetTotals]], or null if nothing is filled in.
async function payrollPdf(rows, totals, period, draft, hours) {
  const pdf = createPdf({
    size: 'A4', landscape: true, title: `Payroll - ${monthLabel(period)}`,
    margins: { left: 8 * mm, right: 8 * mm, top: 10 * mm, bottom: 10 * mm },
  });
  const cell = { size: 7.5, leading: 10 };
  const num = { align: 'right' };
  const bold = { bold: true };
  const head = [{ text: 'Name', bold: true, color: '#ffffff' }, { text: 'Phone', bold: true, color: '#ffffff' },
    { text: 'Leave days', bold: true, color: '#ffffff', ...num },
    ...COLUMNS.map((c) => ({ text: LABELS[c], bold: true, color: '#ffffff', ...num }))];
  const data = [head];
  for (const r of rows) {
    const w = working(r);
    data.push([{ text: r.name }, { text: r.phone || '' }, { text: r.leave_days ? g(r.leave_days) : '-', ...num },
      ...COLUMNS.map((c) => {
        const runs = [{ text: money(r[c]) }];
        if (w[c] && EARNINGS.includes(c) && r[c]) runs.push({ text: `\n${w[c]}`, size: 5.5, color: '#6b7078' });
        return { text: runs, ...num, bold: c === 'amount_due' };
      })]);
  }
  data.push([{ text: 'TOTAL', ...bold }, { text: '' }, { text: totals.leave_days ? g(totals.leave_days) : '-', ...num, ...bold },
    ...COLUMNS.map((c) => ({ text: money(totals[c]), ...num, ...bold }))]);
  const widths = [30, 20, 13, ...EARNINGS.map(() => 19), 19, ...DEDUCTIONS.map(() => 16), 20];
  const scale = (pdf.width / mm) / widths.reduce((a, b) => a + b, 0);

  pdf.paragraph('Printex Engineers - Payroll', { size: 15, leading: 19, bold: true });
  pdf.paragraph([{ text: `${monthLabel(period)} · ${rows.length} people · amounts in KSh${draft ? ' · ' : ''}` },
    ...(draft ? [{ text: DRAFT, bold: true }] : [])], { size: 9, leading: 10 });
  pdf.spacer(8);
  const fills = [{ from: [0, 0], to: [-1, 0], color: INK }];
  for (let i = 2; i < data.length - 1; i += 2) fills.push({ from: [0, i], to: [-1, i], color: SOFT });
  fills.push({ from: [0, -1], to: [-1, -1], color: TOTAL_BG });
  pdf.table({ widths: widths.map((w) => w * scale * mm), rows: data, header: 1, style: cell, fills, grid: GRID, pad: { left: 3, right: 3, top: 4, bottom: 4 } });

  if (hours) {
    const table = [[{ text: 'Name', bold: true, color: '#ffffff' }, ...HOURS.map(([, label]) => ({ text: label, bold: true, color: '#ffffff', ...num }))],
      ...hours.map(([name, t]) => [{ text: name }, ...HOURS.map(([k]) => ({ text: count(t[k]), ...num }))]),
      [{ text: 'TOTAL', ...bold }, ...HOURS.map(([k]) => ({ text: count(pyRound(hours.reduce((n, [, t]) => n + t[k], 0))), ...num, ...bold }))]];
    const shade = [{ from: [0, 0], to: [-1, 0], color: INK }];
    for (let i = 2; i < table.length - 1; i += 2) shade.push({ from: [0, i], to: [-1, i], color: SOFT });
    shade.push({ from: [0, -1], to: [-1, -1], color: TOTAL_BG });
    pdf.spacer(12);
    // Keep the heading with its table: start a new page if there is not room.
    pdf.keep((18 + 6 * table.length) * mm);
    pdf.paragraph('Hours worked (from the timesheet)', { size: 12, leading: 16, bold: true });
    pdf.spacer(5);
    pdf.table({ widths: [55 * mm, ...HOURS.map(() => 24 * mm)], rows: table, header: 1, style: cell, fills: shade, grid: GRID, align: 'left' });
  }
  return pdf.end();
}

async function payslipPdf(row, period, draft, hours) {
  const pdf = createPdf({
    size: 'A5', title: `Payslip - ${row.name} - ${monthLabel(period)}`,
    margins: { left: 12 * mm, right: 12 * mm, top: 12 * mm, bottom: 12 * mm },
  });
  const base = { size: 9.5, leading: 12 };
  const w = working(row);
  const white = { bold: true, color: '#ffffff' };
  const paid = row.paid_on ? `Paid on ${row.paid_on}` : 'Not yet marked as paid';

  pdf.paragraph('Printex Engineers - Payslip', { size: 15, leading: 19, bold: true });
  pdf.paragraph(`${row.name} · ${row.phone || ''}`, { ...base, bold: true });
  pdf.paragraph([{ text: `${monthLabel(period)} · ${paid}${draft ? ' · ' : ''}` }, ...(draft ? [{ text: DRAFT, bold: true }] : [])], base);
  pdf.paragraph(`Days on leave this month: ${g(row.leave_days)}`, { ...base, bold: true });
  if (hours) pdf.paragraph(`Hours: regular ${g(hours.regular)} · overtime ${g(hours.overtime)} · total ${g(hours.total)}`, base);

  const block = (heading, fields, totalLabel, total) => pdf.table({
    widths: [pdf.width * 0.30, pdf.width * 0.47, pdf.width * 0.23],
    rows: [[{ text: heading, ...white }, { text: 'Worked out', ...white }, { text: 'KSh', ...white, align: 'right' }],
      ...fields.map((f) => [{ text: LABELS[f] }, { text: w[f] || '', size: 8, color: '#6b7078' }, { text: money(row[f]), align: 'right' }]),
      [{ text: totalLabel, bold: true }, '', { text: money(total, false), bold: true, align: 'right' }]],
    style: base,
    fills: [{ from: [0, 0], to: [-1, 0], color: INK }, { from: [0, -1], to: [-1, -1], color: SOFT }],
    grid: GRID,
  });
  pdf.spacer(8);
  block('Earnings', EARNINGS, 'Total', row.total);
  pdf.spacer(6);
  block('Deductions', DEDUCTIONS, 'Total deductions', row.deductions);
  pdf.spacer(8);
  pdf.table({
    widths: [pdf.width * 0.5, pdf.width * 0.5],
    rows: [[{ text: 'AMOUNT DUE', ...white }, { text: `KSh ${money(row.amount_due, false)}`, ...white, align: 'right' }]],
    style: base, fills: [{ from: [0, 0], to: [-1, -1], color: INK }], grid: null, pad: { top: 6, bottom: 6 },
  });
  return pdf.end();
}

function payeFormula(taxable) {
  const parts = [];
  let floor = 0;
  for (const [top, rate] of PAYE_BANDS) {
    const upper = top === null ? taxable : `MIN(${taxable},${top / 100})`;
    parts.push(`MAX(0,${upper}-${floor / 100})*${rate}`);
    floor = top;
  }
  return `ROUND(MAX(0,${parts.join('+')}-${PAYE_RELIEF / 100}),2)`;
}

// The business's sheet with the inputs behind it and live formulas.
async function payrollExcel(rows, period, draft, hours) {
  const layout = [['name', 'NAME'], ['phone', 'Phone No'], ['leave_days', 'Leave days'], ['days_worked', 'Days'], ['daily_rate', 'Day rate'],
    ['sundays', 'Sundays'], ['ot_hours', 'O.T hours'], ['ot_rate', 'O.T rate'], ['et_hours', 'E.T hours'], ['hour_rate', 'Hour rate'], ['fare_days', 'Fare days'], ['fare_rate', 'Fare rate'],
    ...EARNINGS.map((c) => [c, LABELS[c]]), ['total', LABELS.total], ['statutory_basic', 'Statutory basic'],
    ...DEDUCTIONS.map((c) => [c, LABELS[c]]), ['amount_due', LABELS.amount_due]];
  const keys = layout.map(([k]) => k);
  const col = Object.fromEntries(keys.map((k, i) => [k, xl.letter(i + 1)]));
  const inMoney = new Set([...EARNINGS, ...DEDUCTIONS, 'daily_rate', 'hour_rate', 'ot_rate', 'fare_rate', 'statutory_basic', 'total', 'amount_due']);
  const wb = xl.workbook();
  const ws = wb.addWorksheet(monthLabel(period).slice(0, 31));
  ws.getCell('A1').value = `Printex Engineers - Payroll, ${monthLabel(period)} (KSh)${draft ? ` - ${DRAFT}` : ''}`;
  ws.getCell('A1').font = xl.font({ size: 14, bold: true });
  ws.getRow(2).values = layout.map(([, label]) => label);
  const first = 3;
  const f = (s) => ({ formula: s });
  rows.forEach((r, i) => {
    const n = first + i;
    const at = Object.fromEntries(keys.map((k) => [k, `${col[k]}${n}`]));
    const line = {};
    for (const k of keys) if (k !== 'total' && k !== 'amount_due') line[k] = inMoney.has(k) ? r[k] / 100 : r[k];
    line.phone = r.phone || '';
    line.total = f(`SUM(${at[EARNINGS[0]]}:${at[EARNINGS[EARNINGS.length - 1]]})`);
    line.amount_due = f(`IF(${at.total}=0,0,ROUND(${at.total}-SUM(${at[DEDUCTIONS[0]]}:${at[DEDUCTIONS[DEDUCTIONS.length - 1]]}),0))`);
    if (r.daily_rate && r.days_worked !== null) line.wages = f(`${at.days_worked}*${at.daily_rate}`);
    const ot = [];
    if (r.daily_rate && r.sundays !== null) ot.push(`${at.sundays}*${at.daily_rate}*2`);
    if (r.ot_hours !== null) ot.push(`${at.ot_hours}*${at.ot_rate}`);
    if (ot.length) line.ot = f(ot.join('+'));
    if (r.et_hours !== null) line.et = f(`${at.et_hours}*${at.hour_rate}`);
    if (r.fare_days !== null) line.fare = f(`${at.fare_days}*${at.fare_rate}`);
    if (r.statutory_basic) {
      const basic = at.statutory_basic;
      line.housing_levy = f(`ROUND(${basic}*0.015,2)`);
      line.nssf = f(`ROUND(MIN(${basic},${NSSF_CEILING / 100})*0.06,2)`);
      line.shif = f(`ROUND(MAX(${basic}*0.0275,${SHIF_MINIMUM / 100}),2)`);
      line.paye = f(payeFormula(`(${basic}-${at.housing_levy}-${at.nssf}-${at.shif})`));
    }
    ws.getRow(n).values = keys.map((k) => line[k]);
  });
  const last = first + rows.length - 1;
  const summed = new Set([...EARNINGS, ...DEDUCTIONS, 'total', 'amount_due', 'leave_days']);
  const totalRow = last + 1;
  ws.getRow(totalRow).values = keys.map((k) => {
    if (k === 'name') return 'TOTAL';
    return summed.has(k) ? f(`SUM(${col[k]}${first}:${col[k]}${last})`) : null;
  });
  const border = xl.thin('BFBFBF');
  for (let n = 2; n <= totalRow; n += 1) {
    keys.forEach((key, i) => {
      const c = ws.getCell(n, i + 1);
      c.border = border;
      if (inMoney.has(key) && n > 2) c.numFmt = '#,##0.00;-#,##0.00;"-"';
    });
  }
  keys.forEach((key, i) => {
    const c = ws.getCell(2, i + 1);
    c.font = xl.font({ bold: true, color: 'FFFFFF' });
    c.fill = xl.solid('14151A');
    c.alignment = { horizontal: key === 'name' || key === 'phone' ? 'left' : 'right' };
    ws.getCell(totalRow, i + 1).font = xl.font({ bold: true });
    ws.getColumn(i + 1).width = key === 'name' ? 24 : key === 'phone' ? 14 : 12;
  });
  ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 2, topLeftCell: 'C3' }];
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  if (hours) {
    const sheet = wb.addWorksheet('Hours worked');
    sheet.getCell('A1').value = `Printex Engineers - Hours worked, ${monthLabel(period)}${draft ? ` - ${DRAFT}` : ''}`;
    sheet.getCell('A1').font = xl.font({ size: 14, bold: true });
    sheet.getRow(2).values = ['Name', ...HOURS.map(([, label]) => label)];
    hours.forEach(([name, t], i) => { sheet.getRow(3 + i).values = [name, ...HOURS.map(([k]) => t[k])]; });
    const end = 2 + hours.length;
    sheet.getRow(end + 1).values = ['TOTAL', ...HOURS.map((_, i) => f(`SUM(${xl.letter(i + 2)}3:${xl.letter(i + 2)}${end})`))];
    for (let n = 2; n <= end + 1; n += 1) for (let c = 1; c <= HOURS.length + 1; c += 1) sheet.getCell(n, c).border = border;
    for (let c = 1; c <= HOURS.length + 1; c += 1) {
      sheet.getCell(2, c).font = xl.font({ bold: true, color: 'FFFFFF' });
      sheet.getCell(2, c).fill = xl.solid('14151A');
      sheet.getCell(end + 1, c).font = xl.font({ bold: true });
      sheet.getColumn(c).width = c === 1 ? 28 : 13;
    }
    sheet.pageSetup = { fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  }
  return xl.save(wb);
}

module.exports = { payrollPdf, payslipPdf, payrollExcel, monthLabel, g, DRAFT, GRID, INK };
