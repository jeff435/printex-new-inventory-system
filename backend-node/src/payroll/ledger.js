'use strict';
// Loans and savings across the months, built from the payrolls already saved
// (backend/app/payroll/ledger.py). Each month's payroll holds what was deducted
// from a person for their loan and for their savings, so this adds those up per
// person and per month. Finalised months count as done; drafts are pending. No
// loan amount or balance is stored anywhere, so this is what was deducted, not
// what is still owed. Money is whole KSh cents.
const { createPdf, mm } = require('../lib/pdf');
const xl = require('../lib/xlsx');
const { monthLabel, DRAFT, GRID, INK } = require('./exports');

const KINDS = { loan: 'Loans', savings: 'Savings' };
const SHOWN = 12; // months across the page of the PDF; earlier ones are added into one column
const TOTAL_BG = '#e4f9ef';
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const shortLabel = (period) => `${SHORT[Number(period.slice(5)) - 1]} ${period.slice(0, 4)}`;
const money = (cents, dash = true) => {
  if (dash && !cents) return '-';
  const digits = cents % 100 === 0 ? 0 : 2;
  return (cents / 100).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
};
const sum = (list, pick = (x) => x) => list.reduce((n, x) => n + pick(x), 0);

// rows: one per person per saved month (employee_id, name, phone, period,
// amount). status: each saved month's 'draft' or 'final'. Only people with
// something deducted are kept, biggest total first.
function buildLedger(kind, rows, status) {
  const periods = Object.keys(status).sort();
  const people = new Map();
  for (const r of rows) {
    if (!people.has(r.employee_id)) people.set(r.employee_id, { employee_id: r.employee_id, name: r.name, phone: r.phone, months: {} });
    people.get(r.employee_id).months[r.period] = r.amount;
  }
  const newest = periods.length ? periods[periods.length - 1] : null;
  const byMonth = Object.fromEntries(periods.map((p) => [p, 0]));
  const kept = [];
  for (const p of people.values()) {
    const entries = Object.entries(p.months);
    const final = sum(entries.filter(([per]) => status[per] === 'final'), ([, a]) => a);
    const draft = sum(entries.filter(([per]) => status[per] !== 'final'), ([, a]) => a);
    if (final + draft <= 0) continue;
    const paying = entries.filter(([, a]) => a > 0).map(([per]) => per).sort();
    Object.assign(p, {
      final, draft, total: final + draft, active_months: paying.length, first: paying[0], last: paying[paying.length - 1],
      latest: newest && p.months[newest] !== undefined ? p.months[newest] : 0,
    });
    for (const [per, a] of entries) byMonth[per] += a;
    kept.push(p);
  }
  const key = (p) => p.name.toLowerCase();
  kept.sort((a, b) => (b.total - a.total) || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const totals = {
    final: sum(kept, (p) => p.final), draft: sum(kept, (p) => p.draft), total: sum(kept, (p) => p.total),
    people: kept.length, paying_now: kept.filter((p) => p.latest > 0).length, newest,
  };
  return { kind, periods: periods.map((period) => ({ period, status: status[period] })), people: kept, by_month: byMonth, totals };
}

const noteText = (ledger) => `Amounts ${ledger.kind === 'loan' ? 'deducted for loan repayment' : 'deducted for savings'}, taken from each month's payroll. `
  + 'Finalised months are counted as done; months still in draft are marked draft and counted as pending.';

// ── PDF ──────────────────────────────────────────────────────────────────────
// Everyone, month by month (landscape), or one person's statement.
async function renderPdf(ledger, who) {
  const name = KINDS[ledger.kind];
  const pdf = createPdf({
    size: 'A4', landscape: !who, title: `${name} - ${who ? who.name : 'all staff'}`,
    margins: { left: 9 * mm, right: 9 * mm, top: 9 * mm, bottom: 8 * mm },
  });
  const cell = { size: 8, leading: 10.5 };
  const num = { align: 'right' };
  const head = { size: 7.5, leading: 9, bold: true, color: '#ffffff', align: 'center' };
  const bold = { bold: true };
  const title = { size: 14, leading: 18, bold: true };
  const note = { size: 8.5, leading: 12 };
  const pad = { left: 3, right: 3, top: 2, bottom: 2 };
  const status = Object.fromEntries(ledger.periods.map((p) => [p.period, p.status]));
  const pending = ledger.periods.some((p) => p.status !== 'final');
  const t = ledger.totals;
  const done = [{ text: 'Counted as done (finalised): ' }];

  if (who) {
    const months = Object.keys(who.months).sort();
    const data = [['Month', 'Status', 'Amount (KSh)', 'Running total (KSh)'].map((x) => ({ text: x, ...head }))];
    let run = 0;
    for (const per of months) {
      run += who.months[per];
      data.push([{ text: monthLabel(per) }, { text: status[per] === 'final' ? 'Finalised' : 'Draft' },
        { text: money(who.months[per]), ...num }, { text: money(run), ...num }]);
    }
    data.push([{ text: 'TOTAL', ...bold }, { text: '' }, { text: money(who.total), ...num, ...bold }, { text: money(who.total), ...num, ...bold }]);
    pdf.paragraph(`Printex Engineers - ${name}`, title);
    pdf.paragraph([{ text: who.name, bold: true }, { text: who.phone ? ` · ${who.phone}` : '' }], note);
    pdf.paragraph(noteText(ledger), note);
    pdf.spacer(6);
    pdf.paragraph([...done, { text: `KSh ${money(who.final, false)}`, bold: true }, { text: ' · Pending (draft): ' },
      { text: `KSh ${money(who.draft, false)}`, bold: true }, { text: ' · Months with a deduction: ' }, { text: String(who.active_months), bold: true }], note);
    pdf.spacer(6);
    pdf.table({
      widths: [48 * mm, 36 * mm, 50 * mm, pdf.width - 134 * mm], rows: data, header: 1, style: cell, pad, grid: GRID,
      fills: [{ from: [0, 0], to: [-1, 0], color: INK }, { from: [0, -1], to: [-1, -1], color: TOTAL_BG }],
    });
    if (pending) {
      pdf.spacer(4);
      pdf.paragraph(`${DRAFT} - some months above are still drafts.`, note);
    }
    return pdf.end();
  }

  const pers = ledger.periods.map((p) => p.period);
  const shown = pers.slice(-SHOWN);
  const earlier = pers.slice(0, Math.max(0, pers.length - SHOWN));
  const monthHead = (per) => ({ text: shortLabel(per) + (status[per] === 'final' ? '' : '\ndraft'), ...head });
  const data = [[{ text: 'Name', bold: true, color: '#ffffff' }, ...shown.map(monthHead),
    ...(earlier.length ? [{ text: 'Earlier', ...head }] : []), { text: 'Total', ...head }]];
  for (const p of ledger.people) {
    data.push([{ text: p.name }, ...shown.map((per) => ({ text: money(p.months[per] || 0), ...num })),
      ...(earlier.length ? [{ text: money(sum(earlier, (per) => p.months[per] || 0)), ...num }] : []),
      { text: money(p.total), ...num, ...bold }]);
  }
  data.push([{ text: 'TOTAL', ...bold }, ...shown.map((per) => ({ text: money(ledger.by_month[per]), ...num, ...bold })),
    ...(earlier.length ? [{ text: money(sum(earlier, (per) => ledger.by_month[per])), ...num, ...bold }] : []),
    { text: money(t.total), ...num, ...bold }]);
  const first = 46 * mm;
  const others = data[0].length - 1;
  pdf.paragraph(`Printex Engineers - ${name}`, title);
  pdf.paragraph([{ text: `${ledger.people.length} people · ${pers.length} saved months` }, ...(pending ? [{ text: ' · ' }, { text: DRAFT, bold: true }] : [])], note);
  pdf.paragraph(noteText(ledger), note);
  pdf.spacer(6);
  pdf.paragraph([...done, { text: `KSh ${money(t.final, false)}`, bold: true }, { text: ' · Pending (draft): ' }, { text: `KSh ${money(t.draft, false)}`, bold: true },
    { text: ' · Total: ' }, { text: `KSh ${money(t.total, false)}`, bold: true }, { text: ' · Deducting in the newest month: ' },
    { text: String(t.paying_now), bold: true }], note);
  pdf.spacer(6);
  pdf.table({
    widths: [first, ...Array(others).fill((pdf.width - first) / others)], rows: data, header: 1, style: cell, pad, grid: GRID,
    fills: [{ from: [0, 0], to: [-1, 0], color: INK }, { from: [0, -1], to: [-1, -1], color: TOTAL_BG }],
  });
  if (!ledger.people.length) pdf.paragraph(`Nothing has been deducted for ${name.toLowerCase()} in any saved payroll yet.`, note);
  return pdf.end();
}

// ── Excel ────────────────────────────────────────────────────────────────────
const border = xl.thin('BFBFBF');
const MONEY = '#,##0.00;-#,##0.00;"-"';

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
  paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
  margins: { left: 0.35, right: 0.35, top: 1, bottom: 1, header: 0.5, footer: 0.5 },
  printTitlesRow: rowsToRepeat,
});

// Everyone as a month-by-month table with live totals, or one person's
// statement with a running total.
async function renderExcel(ledger, who) {
  const name = KINDS[ledger.kind];
  const status = Object.fromEntries(ledger.periods.map((p) => [p.period, p.status]));
  const wb = xl.workbook();

  if (who) {
    const ws = wb.addWorksheet('Statement');
    ws.getCell('A1').value = `Printex Engineers - ${name} statement`;
    ws.getCell('A1').font = xl.font({ size: 13, bold: true });
    ws.getCell('A2').value = who.name;
    ws.getCell('A2').font = xl.font({ size: 12, bold: true });
    headRow(ws, 4, ['Month', 'Status', 'Amount (KSh)', 'Running total (KSh)']);
    const months = Object.keys(who.months).sort();
    const first = 5;
    const last = 4 + months.length;
    months.forEach((per, i) => {
      const n = first + i;
      const values = [monthLabel(per), status[per] === 'final' ? 'Finalised' : 'Draft', who.months[per] / 100, { formula: `SUM($C$${first}:C${n})` }];
      values.forEach((value, col) => {
        const c = ws.getCell(n, col + 1);
        c.value = value;
        c.border = border;
        c.alignment = { horizontal: col < 2 ? 'left' : 'right', vertical: 'middle' };
        if (col > 1) c.numFmt = MONEY;
      });
    });
    const total = last + 1;
    ws.getCell(total, 1).value = 'TOTAL';
    ws.getCell(total, 3).value = { formula: `SUM(C${first}:C${last})` };
    for (let col = 1; col <= 4; col += 1) {
      const c = ws.getCell(total, col);
      c.font = xl.font({ bold: true });
      c.fill = xl.solid('E4F9EF');
      c.border = border;
      if (col === 3) c.numFmt = MONEY;
    }
    [['Counted as done (finalised)', 'Finalised'], ['Pending (draft)', 'Draft']].forEach(([label, word], i) => {
      ws.getCell(total + 2 + i, 1).value = label;
      const c = ws.getCell(total + 2 + i, 3);
      c.value = { formula: `SUMIF(B${first}:B${last},"${word}",C${first}:C${last})` };
      c.font = xl.font({ bold: true });
      c.numFmt = MONEY;
    });
    [24, 14, 18, 20].forEach((width, i) => { ws.getColumn(i + 1).width = width; });
    ws.views = [{ state: 'frozen', ySplit: 4, topLeftCell: 'A5' }];
    ws.pageSetup = page('4:4');
    return xl.save(wb);
  }

  const ws = wb.addWorksheet(name);
  ws.getCell('A1').value = `Printex Engineers - ${name} by month (KSh)`;
  ws.getCell('A1').font = xl.font({ size: 13, bold: true });
  const pers = ledger.periods.map((p) => p.period);
  headRow(ws, 3, ['Name', ...pers.map((per) => shortLabel(per) + (status[per] === 'final' ? '' : ' (draft)')), 'Total']);
  const first = 4;
  const people = ledger.people;
  const last = first + people.length - 1;
  const end = xl.letter(pers.length + 1);
  people.forEach((p, i) => {
    const n = first + i;
    const values = [p.name, ...pers.map((per) => (p.months[per] || 0) / 100), { formula: `SUM(B${n}:${end}${n})` }];
    values.forEach((value, col) => {
      const c = ws.getCell(n, col + 1);
      c.value = value;
      c.border = border;
      if (col > 0) {
        c.numFmt = MONEY;
        c.alignment = { horizontal: 'right', vertical: 'middle' };
      }
    });
  });
  const total = last + 1;
  ws.getCell(total, 1).value = 'TOTAL';
  for (let col = 2; col <= pers.length + 2; col += 1) {
    const letter = xl.letter(col);
    ws.getCell(total, col).value = people.length ? { formula: `SUM(${letter}${first}:${letter}${last})` } : 0;
  }
  for (let col = 1; col <= pers.length + 2; col += 1) {
    const c = ws.getCell(total, col);
    c.font = xl.font({ bold: true });
    c.fill = xl.solid('E4F9EF');
    c.border = border;
    if (col > 1) c.numFmt = MONEY;
  }
  ws.getColumn(1).width = 28;
  for (let col = 2; col <= pers.length + 2; col += 1) ws.getColumn(col).width = 13;
  ws.views = [{ state: 'frozen', xSplit: 1, ySplit: 3, topLeftCell: 'B4' }];
  ws.pageSetup = page('3:3');

  // One line per person: how long it has run and where it stands.
  const sm = wb.addWorksheet('Summary');
  sm.getCell('A1').value = `Printex Engineers - ${name} summary (KSh)`;
  sm.getCell('A1').font = xl.font({ size: 13, bold: true });
  headRow(sm, 3, ['Name', 'Phone', 'Months deducted', 'First month', 'Last month', 'Counted as done', 'Pending (draft)', 'Total', 'Newest month']);
  people.forEach((p, i) => {
    const values = [p.name, p.phone || '', p.active_months, shortLabel(p.first), shortLabel(p.last),
      p.final / 100, p.draft / 100, p.total / 100, p.latest / 100];
    values.forEach((value, col) => {
      const c = sm.getCell(4 + i, col + 1);
      c.value = value;
      c.border = border;
      if (col >= 5) c.numFmt = MONEY;
    });
  });
  [28, 16, 16, 13, 13, 16, 16, 14, 14].forEach((width, i) => { sm.getColumn(i + 1).width = width; });
  sm.pageSetup = page('3:3');
  return xl.save(wb);
}

module.exports = { buildLedger, renderPdf, renderExcel, KINDS };
