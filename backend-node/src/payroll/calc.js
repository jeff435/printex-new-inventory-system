'use strict';
// The pay calculation and the timesheet totals (backend/app/payroll/models.py
// and timesheet.py). Money is whole KSh cents. Multiplication is done with
// exact decimals, as Python's Decimal does, so no cent is lost to rounding.

const { dec, mul, add, sub, less, min, toCents } = require('../lib/decimal');
const { pyRound } = require('../lib/py');

const EARNINGS = ['et', 'ot', 'wages', 'fare'];
const DEDUCTIONS = ['housing_levy', 'nssf', 'shif', 'advance', 'loan', 'savings', 'paye'];
const MONEY_FIELDS = [...EARNINGS, ...DEDUCTIONS];
const QUANTITIES = ['days_worked', 'sundays', 'ot_hours', 'et_hours', 'fare_days'];
const RATES = ['daily_rate', 'hour_rate', 'ot_rate', 'fare_rate', 'statutory_basic'];
const HOUR_RATE = 15000; // KSh 150
const OT_RATE = 15000; // KSh 150 an overtime hour until it is changed
const FARE_RATE = 20000; // KSh 200

const LABELS = {
  et: 'E.T', ot: 'O.T', wages: 'Wages', fare: 'Fare', total: 'Total',
  housing_levy: 'Housing levy', nssf: 'NSSF', shif: 'SHIF', advance: 'Advance',
  loan: 'Loan', savings: 'Savings', paye: 'PAYE', amount_due: 'Amount due',
};

// Statutory rates (monthly). PAYE bands are [upper limit in cents, rate].
const NSSF_CEILING = 10800000; // KSh 108,000
const SHIF_MINIMUM = 30000; // KSh 300
const PAYE_RELIEF = 240000; // KSh 2,400
const PAYE_BANDS = [[2400000, '0.10'], [3233300, '0.25'], [50000000, '0.30'], [80000000, '0.325'], [null, '0.35']];

const times = (quantity, rate) => toCents(mul(dec(quantity), dec(rate)));

// Housing levy, NSSF, SHIF and PAYE on a monthly basic figure.
function statutory(basic) {
  const b = dec(basic);
  const housing = toCents(mul(b, dec('0.015')));
  const nssf = toCents(mul(min(b, dec(NSSF_CEILING)), dec('0.06')));
  const shif = Math.max(toCents(mul(b, dec('0.0275'))), SHIF_MINIMUM);
  const taxable = sub(b, dec(housing + nssf + shif));
  let tax = dec(0);
  let floor = dec(0);
  for (const [top, rate] of PAYE_BANDS) {
    const ceiling = top === null ? taxable : min(taxable, dec(top));
    if (less(floor, ceiling)) tax = add(tax, mul(sub(ceiling, floor), dec(rate)));
    floor = top === null ? ceiling : dec(top);
  }
  return { housing_levy: housing, nssf, shif, paye: Math.max(0, toCents(sub(tax, dec(PAYE_RELIEF)))) };
}

const has = (v) => v !== null && v !== undefined;

// Writes the worked-out amounts onto a line. A quantity of null leaves that
// amount as typed; so does a day rate or statutory basic of zero.
function calculate(e) {
  if (e.daily_rate && has(e.days_worked)) e.wages = times(e.days_worked, e.daily_rate);
  // O.T is the Sunday pay plus the overtime hours. With neither filled in, it stays as typed.
  const ot = [];
  if (e.daily_rate && has(e.sundays)) ot.push(times(e.sundays, e.daily_rate * 2));
  if (has(e.ot_hours)) ot.push(times(e.ot_hours, has(e.ot_rate) ? e.ot_rate : OT_RATE));
  if (ot.length) e.ot = ot.reduce((n, c) => n + c, 0);
  if (has(e.et_hours)) e.et = times(e.et_hours, e.hour_rate);
  if (has(e.fare_days)) e.fare = times(e.fare_days, e.fare_rate);
  if (e.statutory_basic) Object.assign(e, statutory(e.statutory_basic));
  return e;
}

// Every amount and the inputs behind it, plus what the pay sheet derives.
function figures(e) {
  const out = {};
  for (const f of [...MONEY_FIELDS, ...RATES]) out[f] = Number(e[f] || 0);
  for (const f of QUANTITIES) out[f] = has(e[f]) ? Number(e[f]) : null;
  out.leave_days = Number(e.leave_days || 0);
  out.total = EARNINGS.reduce((n, f) => n + out[f], 0);
  out.deductions = DEDUCTIONS.reduce((n, f) => n + out[f], 0);
  const net = out.total - out.deductions;
  const shillings = Math.floor((Math.abs(net) + 50) / 100); // half a shilling rounds up
  out.amount_due = out.total === 0 ? 0 : (net >= 0 ? shillings : -shillings) * 100;
  return out;
}

// ── Timesheet ────────────────────────────────────────────────────────────────
const LONG_DAY = 5; // hours: a break is only taken off a day longer than this
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function daysIn(period) {
  const [y, m] = period.split('-').map(Number);
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(Date.UTC(y, m - 1, i + 1));
    return { day: i + 1, date, weekday: WEEKDAYS[date.getUTCDay()], sunday: date.getUTCDay() === 0 };
  });
}

const minutes = (clock) => { const [h, m] = clock.split(':').map(Number); return h * 60 + m; };

// { regular, overtime, total } for one day, or null if there are no hours.
function dayHours(cell, sunday, normal, rest) {
  if (cell.in && cell.out) {
    const span = (((minutes(cell.out) - minutes(cell.in)) % 1440) + 1440) % 1440 / 60; // past midnight is fine
    const total = span > LONG_DAY ? Math.max(0, span - rest) : span;
    const regular = sunday ? 0 : Math.min(total, normal);
    return { regular: pyRound(regular), overtime: pyRound(total - regular), total: pyRound(total) };
  }
  if (cell.h) return { regular: 0, overtime: Number(cell.h), total: Number(cell.h) }; // extra hours typed alone
  return null;
}

// Days are Monday to Saturday present; Sundays are counted apart because they
// are paid double. weekday_overtime is what payroll pays as extra time.
function sheetTotals(sheet, period, normal, rest) {
  const out = { days: 0, sundays: 0, leave: 0, absent: 0, regular: 0, overtime: 0, total: 0, weekday_overtime: 0 };
  for (const { day, sunday } of daysIn(period)) {
    const cell = (sheet || {})[String(day)] || {};
    if (cell.m === 'P') out[sunday ? 'sundays' : 'days'] += 1;
    else if (cell.m === 'L') out.leave += 1;
    else if (cell.m === 'A') out.absent += 1;
    const hours = dayHours(cell, sunday, normal, rest);
    if (hours) {
      out.regular += hours.regular;
      out.overtime += hours.overtime;
      out.total += hours.total;
      if (!sunday) out.weekday_overtime += hours.overtime;
    }
  }
  for (const key of ['regular', 'overtime', 'total', 'weekday_overtime']) out[key] = pyRound(out[key]);
  return out;
}

module.exports = {
  EARNINGS, DEDUCTIONS, MONEY_FIELDS, QUANTITIES, RATES, HOUR_RATE, OT_RATE, FARE_RATE, LABELS, NSSF_CEILING,
  PAYE_BANDS, PAYE_RELIEF, SHIF_MINIMUM, LONG_DAY, statutory, calculate, figures, daysIn, dayHours,
  sheetTotals, pyRound,
};
