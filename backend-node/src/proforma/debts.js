'use strict';
// Debts - which companies still owe money on their proforma invoices
// (port of backend/app/proforma/debts.py). An invoice is a debt while it has
// gone to the customer (sent / accepted) and its payments do not yet add up to
// its total. Everyone on staff sees every company's debts.
const db = require('../db');
const { workbook, save, solid, font } = require('../lib/xlsx');
const { createPdf, mm, INK } = require('../lib/pdf');
const c = require('./common');
const service = require('./service');
const { summariseLines } = require('../analytics/demand');

const money = (cents) => (cents || 0) / 100;
const dateOnly = (d) => (d ? String(d).slice(0, 10) : null);
const companyKey = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();

const DAY = 86400000;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
// When payment is expected: the invoice's own "valid until" date when it has one
// (and it is not before the invoice date), otherwise 30 days after the invoice date.
function dueDate(inv, date) {
  if (!date) return null;
  const raw = String(inv.valid_until || '').trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw) && raw >= date) return raw;
  return addDays(date, 30);
}

const APPLIES_LABEL = { PARTS: 'parts', SERVICES: 'services', UNKNOWN: 'parts or services (not sure which)' };
const appliesLabel = (t) => APPLIES_LABEL[t] || 'parts or services';

// Money a company paid that is not matched to an invoice yet (migration 031). If the
// table is missing the page simply has no cheques.
async function loadCheques() {
  try {
    const rows = await db.q(
      `SELECT id::text AS id, customer_key, customer_name, amount_kes, to_char(paid_on, 'YYYY-MM-DD') AS paid_on,
              method, applies_to, reference, note FROM company_payments ORDER BY paid_on, created_at`,
    );
    return rows.map((r) => ({ ...r, amount_kes: Number(r.amount_kes) }));
  } catch (e) {
    return [];
  }
}

async function buildDebts() {
  const cheques = await loadCheques();
  const chequesByKey = new Map();
  for (const ch of cheques) {
    if (!chequesByKey.has(ch.customer_key)) chequesByKey.set(ch.customer_key, []);
    chequesByKey.get(ch.customer_key).push(ch);
  }
  const paidAll = new Map(); // everything each company has paid on its invoices, paid-off ones included
  const invoices = await service.load(db, db.where(), 'ORDER BY i.created_at');
  const today = c.localToday();
  const companies = new Map();
  const payments = [];
  const settled = []; // invoices already paid in full, for payment-reliability figures

  const linesByCompany = new Map();
  for (const inv of invoices) {
    const [paid, balance] = service.paidAndBalance(inv);
    if (!['draft', 'void', 'expired'].includes(inv.status)) {
      const k = companyKey(inv.customer_name);
      if (!linesByCompany.has(k)) linesByCompany.set(k, []);
      linesByCompany.get(k).push(...inv.items);
      paidAll.set(k, (paidAll.get(k) || 0) + paid);
    }
    if (inv.status === 'paid' || inv.status === 'converted') {
      const d0 = dateOnly(inv.invoice_date || inv.created_at);
      const lastPayment = inv.payments.map((p) => dateOnly(p.paid_on)).sort().pop();
      const paidOn = dateOnly(inv.paid_on) || lastPayment;
      if (d0 && paidOn) {
        const due0 = dueDate(inv, d0);
        settled.push({
          id: inv.id, customer_name: String(inv.customer_name || '').trim(), pi_number: inv.pi_number, date: d0, due_date: due0,
          agreed_days: daysBetween(d0, due0), paid_on: paidOn, days_to_pay: daysBetween(d0, paidOn), total_kes: inv.total_kes,
        });
      }
    }
    if (!['void', 'expired', 'draft'].includes(inv.status)) {
      if (inv.payments.length) {
        for (const p of inv.payments) {
          payments.push({
            id: p.id, invoice_id: inv.id, pi_number: inv.pi_number, customer_name: inv.customer_name, paid_on: dateOnly(p.paid_on),
            amount_kes: p.amount_kes, method: p.method, reference: p.reference, note: p.note,
          });
        }
      } else if ((inv.status === 'paid' || inv.status === 'converted') && inv.paid_on) {
        payments.push({
          id: `legacy-${inv.id}`, pi_number: inv.pi_number, customer_name: inv.customer_name, paid_on: dateOnly(inv.paid_on),
          amount_kes: inv.total_kes, method: inv.payment_method, reference: inv.payment_reference, note: null,
        });
      }
    }
    if (!['sent', 'accepted'].includes(inv.status) || balance <= 0) continue;

    const date = dateOnly(inv.invoice_date || inv.created_at);
    const due = dueDate(inv, date);
    const key = companyKey(inv.customer_name);
    if (!companies.has(key)) {
      companies.set(key, {
        customer_name: String(inv.customer_name || '').trim() || 'Unnamed customer', customer_phone: inv.customer_phone,
        outstanding_kes: 0, billed_kes: 0, paid_kes: 0, invoices: [],
      });
    }
    const co = companies.get(key);
    co.outstanding_kes += balance;
    co.billed_kes += inv.total_kes;
    co.paid_kes += paid;
    co.invoices.push({
      id: inv.id, pi_number: inv.pi_number, date, status: inv.status, total_kes: inv.total_kes, paid_kes: paid,
      balance_kes: balance,
      // The payments actually recorded on this invoice (so a wrong amount can be corrected).
      payments: inv.payments.map((p) => ({
        id: p.id, amount_kes: p.amount_kes, paid_on: dateOnly(p.paid_on), method: p.method, reference: p.reference, note: p.note,
      })),
      parts_kes: inv.items.reduce((n, it) => n + ((it.kind || 'PART') === 'PART' ? it.line_total_kes : 0), 0),
      services_kes: inv.items.reduce((n, it) => n + (it.kind === 'SERVICE' ? it.line_total_kes : 0), 0),
      days_outstanding: date ? daysBetween(date, today) : null,
      due_date: due, agreed_days: due && date ? daysBetween(date, due) : null,
      days_overdue: due ? Math.max(daysBetween(due, today), 0) : 0,
    });
  }

  // Cheques also show on the payments calendar: the money did come in.
  for (const ch of cheques) {
    payments.push({
      id: `cheque-${ch.id}`, pi_number: `cheque for ${appliesLabel(ch.applies_to)}`, customer_name: ch.customer_name,
      paid_on: ch.paid_on, amount_kes: ch.amount_kes, method: ch.method, reference: ch.reference, note: ch.note,
    });
  }

  for (const [key, co] of companies) {
    // What each company buys: most and least bought part, and the services it has had.
    co.buys = summariseLines(linesByCompany.get(key) || []);
    co.invoices.sort((a, b) => `${a.date || ''}${a.pi_number}`.localeCompare(`${b.date || ''}${b.pi_number}`));
    // Cheques not matched to an invoice are credit: they come off the company's OLDEST
    // unpaid invoices first. No invoice and no stock is changed; whatever is left is "credit".
    const mine = chequesByKey.get(key) || [];
    const total = mine.reduce((n, x) => n + x.amount_kes, 0);
    const forType = (...types) => mine.filter((x) => types.includes(x.applies_to)).reduce((n, x) => n + x.amount_kes, 0);
    let credit = total;
    for (const inv of co.invoices) {
      const used = Math.min(credit, inv.balance_kes);
      inv.cheque_kes = used;
      inv.paid_kes += used;
      inv.balance_kes -= used;
      inv.covered = inv.balance_kes <= 0;
      credit -= used;
    }
    co.cheques = mine;
    co.cheque_kes = total;
    co.cheque_parts_kes = forType('PARTS');
    co.cheque_services_kes = forType('SERVICES');
    co.cheque_unsure_kes = total - co.cheque_parts_kes - co.cheque_services_kes;
    co.credit_kes = credit;
    co.outstanding_kes = co.invoices.reduce((n, i) => n + i.balance_kes, 0);
    co.paid_kes += total - credit;
    co.invoice_paid_total_kes = paidAll.get(key) || 0;
    co.paid_total_kes = (paidAll.get(key) || 0) + total;
  }
  const rows = [...companies.values()].sort((a, b) => b.outstanding_kes - a.outstanding_kes);
  for (const co of rows) {
    const open = co.invoices.filter((i) => !i.covered);
    co.invoice_count = open.length;
    co.oldest_date = (open.find((i) => i.date) || {}).date || null;
  }
  payments.sort((a, b) => String(a.paid_on).localeCompare(String(b.paid_on)));
  const sum = (f) => rows.reduce((n, co) => n + f(co), 0);
  return {
    as_of: today,
    totals: {
      outstanding_kes: sum((co) => co.outstanding_kes), billed_kes: sum((co) => co.billed_kes),
      paid_kes: sum((co) => co.paid_kes), paid_total_kes: sum((co) => co.paid_total_kes),
      cheque_kes: sum((co) => co.cheque_kes), credit_kes: sum((co) => co.credit_kes),
      companies: rows.length, invoices: sum((co) => co.invoice_count),
    },
    companies: rows,
    payments,
    settled,
  };
}

const shown = (iso) => (iso ? c.longDate(iso) : '-');

// One line: what the company buys most and least, and the services it has had.
function buysText(co) {
  const b = co.buys || {};
  const bits = [];
  if (b.most) bits.push(`Buys most: ${b.most.label} (${Math.round(b.most.units).toLocaleString('en-US')} units)`);
  if (b.least) bits.push(`Buys least: ${b.least.label} (${Math.round(b.least.units).toLocaleString('en-US')} units)`);
  if (b.services && b.services.length) bits.push(`Services: ${b.services.slice(0, 5).map((s) => `${s.label} (${s.hours} h)`).join(', ')}`);
  return bits.join(' · ');
}

async function renderExcel(data) {
  const wb = workbook();
  const ws = wb.addWorksheet('Debts');
  const put = (row, column, value, style = {}) => {
    const cell = ws.getCell(row, column);
    cell.value = value;
    Object.assign(cell, style);
  };
  const bold = { font: font({ bold: true }) };
  put(1, 1, data.scope ? `PRINTEX ENGINEERS — DEBT STATEMENT: ${data.scope}` : 'PRINTEX ENGINEERS — OUTSTANDING DEBTS BY COMPANY',
    { font: font({ bold: true, size: 14, color: '14151a' }) });
  put(2, 1, `As at ${c.printedNow()} · ${data.totals.companies} company(ies), ${data.totals.invoices} invoice(s)`);
  ['Company / Invoice no.', 'Invoice date', 'Parts (KES, before VAT)', 'Services (KES, before VAT)', 'Invoice total (KES)',
    'Paid so far (KES)', 'Not paid (KES)', 'Days outstanding']
    .forEach((h, i) => put(4, i + 1, h, { font: font({ bold: true, color: 'FFFFFF' }), fill: solid('14151a') }));
  let r = 5;
  for (const co of data.companies) {
    for (let i = 1; i <= 8; i += 1) ws.getCell(r, i).fill = solid('FEE2E2');
    put(r, 1, co.customer_name, bold);
    r += 1;
    if (buysText(co)) {
      put(r, 1, buysText(co), { font: font({ italic: true, color: '6B7078' }) });
      r += 1;
    }
    for (const inv of co.invoices) {
      [inv.pi_number, shown(inv.date), money(inv.parts_kes), money(inv.services_kes), money(inv.total_kes),
        money(inv.paid_kes), money(inv.balance_kes), inv.days_outstanding].forEach((value, i) => put(r, i + 1, value));
      r += 1;
    }
    put(r, 1, `Total not paid by ${co.customer_name}`, bold);
    put(r, 5, money(co.billed_kes), bold);
    put(r, 6, money(co.paid_kes), bold);
    put(r, 7, money(co.outstanding_kes), { font: font({ bold: true, color: 'B42318' }) });
    r += 1;
    for (const ch of co.cheques || []) {
      const ref = ch.reference ? ` no. ${ch.reference}` : '';
      put(r, 1, `Cheque${ref}, ${shown(ch.paid_on)}, for ${appliesLabel(ch.applies_to)}: KES ${c.kes(ch.amount_kes)} `
        + '(not matched to an invoice; taken off the oldest invoices above)', { font: font({ italic: true, color: '6B7078' }) });
      r += 1;
    }
    for (let i = 1; i <= 8; i += 1) ws.getCell(r, i).fill = solid('DCFCE7');
    put(r, 1, `PAID IN TOTAL by ${co.customer_name} (all invoices + cheques)`, { font: font({ bold: true, color: '0B6B3A' }) });
    put(r, 7, money(co.paid_total_kes), { font: font({ bold: true, color: '0B6B3A' }) });
    r += 1;
    if (co.cheque_kes) {
      put(r, 1, `   of which cheques: KES ${c.kes(co.cheque_kes)} (parts ${c.kes(co.cheque_parts_kes)}, `
        + `services ${c.kes(co.cheque_services_kes)}, not sure ${c.kes(co.cheque_unsure_kes)})`, { font: font({ color: '6B7078' }) });
      r += 1;
    }
    if (co.credit_kes) {
      put(r, 1, `   Credit left over (cheques are more than is owed): KES ${c.kes(co.credit_kes)}`, { font: font({ bold: true, color: '0B6B3A' }) });
      r += 1;
    }
    r += 1;
  }
  put(r, 1, 'GRAND TOTAL PAID', { font: font({ bold: true, size: 12, color: '0B6B3A' }) });
  put(r, 7, money(data.totals.paid_total_kes), { font: font({ bold: true, size: 12, color: '0B6B3A' }) });
  r += 1;
  put(r, 1, 'GRAND TOTAL NOT PAID', { font: font({ bold: true, size: 12 }) });
  put(r, 7, money(data.totals.outstanding_kes), { font: font({ bold: true, size: 12, color: 'B42318' }) });
  [34, 18, 22, 24, 20, 18, 18, 16].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return save(wb);
}

async function renderPdf(data) {
  const pdf = createPdf({
    landscape: true,
    margins: { left: 14 * mm, right: 14 * mm, top: 14 * mm, bottom: 14 * mm },
    title: 'Outstanding debts',
  });
  const small = { size: 8.5, leading: 11 };
  const head = (text, align = 'left') => ({ text, bold: true, color: '#ffffff', align });
  const num = (cents, extra = {}) => ({ text: c.kes(cents), align: 'right', ...extra });

  pdf.paragraph('PRINTEX ENGINEERS LIMITED', { size: 18, leading: 22, bold: true, align: 'center', spaceAfter: 12 });
  pdf.paragraph(data.scope ? `DEBT STATEMENT - ${data.scope}` : 'OUTSTANDING DEBTS BY COMPANY', { size: 14, leading: 18, bold: true, spaceAfter: 6 });
  pdf.paragraph(`As at ${c.printedNow()} · ${data.totals.companies} company(ies) · ${data.totals.invoices} unpaid invoice(s) · amounts in KES`, small);
  pdf.spacer(8);

  const rows = [[head('Company / Invoice no.'), head('Invoice date'), head('Parts', 'right'), head('Services', 'right'),
    head('Invoice total', 'right'), head('Paid so far', 'right'), head('Not paid', 'right')]];
  const fills = [{ from: [0, 0], to: [-1, 0], color: INK }];
  const spans = [];
  for (const co of data.companies) {
    fills.push({ from: [0, rows.length], to: [-1, rows.length], color: '#FEE2E2' });
    rows.push([{ text: co.customer_name, bold: true }, '', '', '', '', '', '']);
    for (const inv of co.invoices) {
      rows.push([inv.pi_number, shown(inv.date), num(inv.parts_kes), num(inv.services_kes), num(inv.total_kes),
        num(inv.paid_kes), num(inv.balance_kes)]);
    }
    if (buysText(co)) {
      fills.push({ from: [0, rows.length], to: [-1, rows.length], color: '#fff7f3' });
      spans.push({ from: [0, rows.length], to: [-1, rows.length] });
      rows.push([buysText(co), '', '', '', '', '', '']);
    }
    fills.push({ from: [0, rows.length], to: [-1, rows.length], color: '#f5f6f8' });
    rows.push([{ text: `Total not paid by ${co.customer_name}`, bold: true }, '', '', '', num(co.billed_kes, { bold: true }),
      num(co.paid_kes, { bold: true }), num(co.outstanding_kes, { bold: true, color: '#b42318' })]);
    for (const ch of co.cheques || []) {
      const ref = ch.reference ? ` no. ${ch.reference}` : '';
      spans.push({ from: [0, rows.length], to: [-1, rows.length] });
      rows.push([`Cheque${ref}, ${shown(ch.paid_on)}, for ${appliesLabel(ch.applies_to)}: KES ${c.kes(ch.amount_kes)} `
        + '(not matched to an invoice yet; taken off the oldest invoices above)', '', '', '', '', '', '']);
    }
    fills.push({ from: [0, rows.length], to: [-1, rows.length], color: '#dcfce7' });
    spans.push({ from: [0, rows.length], to: [5, rows.length] });
    rows.push([{ text: `PAID IN TOTAL by ${co.customer_name} (all invoices + cheques)`, bold: true, color: '#0b6b3a' }, '', '', '', '', '',
      num(co.paid_total_kes, { bold: true, color: '#0b6b3a' })]);
    if (co.cheque_kes) {
      spans.push({ from: [0, rows.length], to: [-1, rows.length] });
      rows.push([`of which cheques: KES ${c.kes(co.cheque_kes)} (parts ${c.kes(co.cheque_parts_kes)}, services ${c.kes(co.cheque_services_kes)}, `
        + `not sure ${c.kes(co.cheque_unsure_kes)})${co.credit_kes ? ` - credit left over: KES ${c.kes(co.credit_kes)}` : ''}`, '', '', '', '', '', '']);
    }
  }
  if (rows.length === 1) rows.push(['No company has an unpaid balance.', '', '', '', '', '', '']);
  const widths = [58, 34, 24, 24, 30, 30, 30];
  const scale = pdf.width / widths.reduce((a, b) => a + b, 0);
  pdf.table({ widths: widths.map((w) => w * scale), rows, header: 1, style: small, grid: '#e6e8eb', gridWidth: 0.5, valign: 'top', fills, spans });
  pdf.spacer(8);
  pdf.paragraph(`GRAND TOTAL PAID: KES ${c.kes(data.totals.paid_total_kes)}`, { ...small, bold: true, align: 'right', color: '#0b6b3a' });
  pdf.paragraph(`GRAND TOTAL NOT PAID: KES ${c.kes(data.totals.outstanding_kes)}`, { ...small, bold: true, align: 'right' });
  return pdf.end();
}

// The same report limited to one company, with its own totals.
function onlyCompany(data, name) {
  const key = companyKey(name);
  const rows = data.companies.filter((co) => companyKey(co.customer_name) === key);
  if (!rows.length) return null;
  const sum = (f) => rows.reduce((n, co) => n + co[f], 0);
  return {
    ...data, scope: rows[0].customer_name, companies: rows,
    payments: data.payments.filter((p) => companyKey(p.customer_name) === key),
    totals: {
      ...data.totals,
      outstanding_kes: sum('outstanding_kes'), billed_kes: sum('billed_kes'), paid_kes: sum('paid_kes'),
      paid_total_kes: sum('paid_total_kes'), cheque_kes: sum('cheque_kes'), credit_kes: sum('credit_kes'),
      companies: 1, invoices: sum('invoice_count'),
    },
  };
}

module.exports = { buildDebts, renderExcel, renderPdf, companyKey, onlyCompany };
