'use strict';
// Port of backend/app/payroll/assistant.py. Each action runs the same route
// function the Payroll page uses, so the pay calculation and the lock on a
// finalised payroll are identical. Money in and out is whole KSh.
const db = require('../db');
const py = require('../lib/py');
const { HttpError } = require('../errors');
const { callRoute } = require('../http');
const { monthLabel } = require('../payroll/exports');

const NAMES = py.MONTHS_LONG.map((m) => m.toLowerCase());
class MonthError extends Error {}

// '2026-12', 'December', 'Dec 2026', 'this / last / next month' -> '2026-12'.
// Empty gives null; anything else throws.
function parseMonth(text) {
  const t = String(text || '').toLowerCase().replace(/,/g, ' ').split(/\s+/).filter(Boolean).join(' ')
    .replace(/^[ .]+|[ .]+$/g, '');
  if (!t) return null;
  const today = py.nairobi();
  const shift = {
    'this month': 0, 'current month': 0, 'last month': -1, 'previous month': -1, 'next month': 1,
  };
  if (Object.prototype.hasOwnProperty.call(shift, t)) {
    const months = today.getUTCFullYear() * 12 + today.getUTCMonth() + shift[t];
    return `${Math.floor(months / 12)}-${py.two((months % 12) + 1)}`;
  }
  if (/^20\d{2}-(0[1-9]|1[0-2])$/.test(t)) return t;
  const match = /^([a-z]{3,9})(?: (20\d{2}))?$/.exec(t);
  if (match) {
    const number = NAMES.findIndex((name) => name.startsWith(match[1])) + 1;
    if (number) return `${match[2] ? Number(match[2]) : today.getUTCFullYear()}-${py.two(number)}`;
  }
  throw new MonthError(`I couldn't tell which month '${text}' means.`);
}

const userFor = async (userId) => (userId ? db.get('users', userId) : null);
const canEdit = (user) => Boolean(user && (['super_admin', 'director', 'secretary'].includes(user.role)));
const NOT_ALLOWED = { error: 'Only a secretary, director or the administrator can create or change a payroll.' };
const link = (period) => `/admin/payroll?month=${period}`;
const brief = (r) => ({
  name: r.name, days_worked: r.days_worked, sundays: r.sundays, overtime_hours: r.ot_hours, leave_days: r.leave_days,
  day_rate: r.daily_rate / 100, gross: r.total / 100, advance: r.advance / 100, loan: r.loan / 100,
  take_home: r.amount_due / 100,
});

const dataFor = (user, period) => callRoute('GET /payroll', { query: { period: period ?? undefined }, user });

// The month asked for, or else the newest saved payroll.
async function pick(user, month) {
  const period = parseMonth(month);
  if (period) return period;
  const saved = (await dataFor(user, null)).payrolls;
  if (!saved.length) throw new HttpError(404, 'There is no payroll yet. Create one first.');
  return saved[0].period;
}

async function guard(job) {
  try {
    return await job();
  } catch (e) {
    if (e instanceof HttpError) return { error: e.detail };
    if (e instanceof MonthError) return { error: e.message };
    throw e;
  }
}

async function listPayrolls({ user_id: userId }) {
  const user = await userFor(userId);
  if (!user) return { error: 'Not signed in.' };
  const saved = (await dataFor(user, null)).payrolls;
  return {
    payrolls: saved.map((s) => ({
      month: monthLabel(s.period), status: s.status, people: s.people, gross: s.gross / 100,
      take_home: s.net / 100, on_leave: s.on_leave, leave_days: s.leave_days, open_in_app: link(s.period),
    })),
  };
}

const getPayroll = ({ user_id: userId, month = null }) => guard(async () => {
  const user = await userFor(userId);
  if (!user) return { error: 'Not signed in.' };
  const period = await pick(user, month);
  const data = await dataFor(user, period);
  if (!data.current) return { error: `There is no payroll for ${monthLabel(period)}.` };
  const c = data.current;
  return {
    month: monthLabel(period), status: c.status, gross: c.gross / 100, take_home: c.net / 100,
    on_leave: c.on_leave, leave_days: c.leave_days, people: data.rows.map(brief), open_in_app: link(period),
  };
});

const createPayroll = ({ user_id: userId, month = null }) => guard(async () => {
  const user = await userFor(userId);
  if (!canEdit(user)) return NOT_ALLOWED;
  const today = py.nairobi();
  const period = parseMonth(month) || `${today.getUTCFullYear()}-${py.two(today.getUTCMonth() + 1)}`;
  const made = await callRoute('POST /payroll/periods', { body: { period }, user });
  const data = await dataFor(user, period);
  return {
    done: true, month: monthLabel(period), status: 'draft', people: made.people,
    no_day_rate_yet: data.rows.filter((r) => !r.daily_rate && !r.wages).map((r) => r.name),
    next: "Fill in each person's days, leave and advance, check the preview, then finalise.",
    open_in_app: link(period),
  };
});

const setPayrollPerson = ({
  user_id: userId, person, month = null, days_worked: daysWorked = null, sundays = null, overtime_hours: overtimeHours = null, extra_hours: extraHours = null,
  fare_days: fareDays = null, leave_days: leaveDays = null, advance = null, loan = null, savings = null,
  day_rate: dayRate = null, monthly_wage: monthlyWage = null, statutory_basic: statutoryBasic = null, overtime_rate: overtimeRate = null,
}) => guard(async () => {
  const user = await userFor(userId);
  if (!canEdit(user)) return NOT_ALLOWED;
  const period = await pick(user, month);
  const { rows } = await dataFor(user, period);
  const sought = String(person || '').toLowerCase().split(/\s+/).filter(Boolean);
  const found = rows.filter((r) => sought.length && sought.every((w) => r.name.toLowerCase().includes(w)));
  if (found.length !== 1) {
    return {
      error: `I need one person: '${person}' matches ${found.length} on ${monthLabel(period)}'s payroll.`,
      people: (found.length ? found : rows).map((r) => r.name),
    };
  }
  const [row] = found;
  if ((Number(daysWorked) || Number(sundays)) && !(Number(dayRate) || row.daily_rate)) {
    return { error: `${row.name} has no day rate yet. Ask for their day rate.` };
  }
  const cents = (value) => py.pyRound(Number(value) * 100, 0);
  const change = {};
  for (const [field, value] of [['days_worked', daysWorked], ['sundays', sundays], ['ot_hours', overtimeHours], ['et_hours', extraHours],
    ['fare_days', fareDays], ['leave_days', leaveDays]]) {
    if (value !== null) change[field] = value;
  }
  for (const [field, value] of [['advance', advance], ['loan', loan], ['savings', savings],
    ['daily_rate', dayRate], ['statutory_basic', statutoryBasic], ['ot_rate', overtimeRate]]) {
    if (value !== null) change[field] = cents(value);
  }
  if (monthlyWage !== null) Object.assign(change, { wages: cents(monthlyWage), daily_rate: 0, days_worked: null, sundays: null });
  if (!Object.keys(change).length) {
    return {
      error: 'Tell me what to change: days, Sundays, overtime hours, extra hours, fare days, leave days, '
        + 'advance, loan, savings, day rate or monthly wage.',
    };
  }
  const out = await callRoute('PATCH /payroll/entries/:entryId', { params: { entryId: row.entry_id }, body: change, user });
  return {
    done: true, month: monthLabel(period), person: { ...brief(out), extra_hours: out.et_hours, fare_days: out.fare_days },
    open_in_app: link(period),
    reply_with: 'List each figure saved (days, Sundays, overtime hours, extra hours, fare days, leave days, advance, '
      + 'loan) and the take-home pay. If one the user gave is missing, call this tool again.',
  };
});

const finalisePayroll = ({ user_id: userId, month = null }) => guard(async () => {
  const user = await userFor(userId);
  if (!canEdit(user)) return NOT_ALLOWED;
  const period = await pick(user, month);
  await callRoute('POST /payroll/periods/:period/finalise', { params: { period }, user });
  return { done: true, month: monthLabel(period), status: 'final', open_in_app: link(period) };
});

const tool = (name, description, properties, required = []) => ({
  type: 'function', function: { name, description, parameters: { type: 'object', properties, required } },
});
const MONTH = { type: 'string', description: "e.g. '2026-12', 'December' or 'this month'. Omit for the newest." };
const number = (description) => ({ type: 'number', description });

const SCHEMAS = [
  tool('list_payrolls', 'Every saved monthly payroll with its status (draft or final) and totals.', {}),
  tool('get_payroll', "One month's payroll: each person's days, leave days, deductions and take-home pay.", { month: MONTH }),
  tool('create_payroll', 'Create (produce / prepare / make) a new draft payroll for a month with everyone on the '
    + 'staff list. Directors and the administrator only. Do it as soon as the user asks.',
  { month: { type: 'string', description: 'Month to create. Omit for the current month.' } }),
  tool('set_payroll_person', "Fill in or change one person's line on a draft payroll. Amounts are whole KSh. "
    + "Pass EVERY figure the user gave, and nothing they didn't. Example: '22 days, 1 Sunday, 6 overtime hours, 4 extra hours, "
    + "2 days leave' -> days_worked 22, sundays 1, overtime_hours 6, extra_hours 4, leave_days 2.", {
    person: { type: 'string' }, month: MONTH,
    days_worked: number('Ordinary days worked.'),
    sundays: number("Number of Sundays worked, e.g. '1 Sunday' -> 1. Sundays are paid double the day rate, as O.T."),
    overtime_hours: number("Other overtime hours, e.g. '6 overtime hours' -> 6. Paid at the person's O.T rate, added to O.T."),
    overtime_rate: number('Pay per overtime hour (O.T rate).'),
    extra_hours: number('Extra-time (E.T) hours, paid at the hour rate.'),
    fare_days: number('Days that fare is paid for.'),
    leave_days: number('Days on leave.'),
    advance: number('Salary advance to deduct.'), loan: number('Loan repayment to deduct.'),
    savings: number('Savings to deduct.'), day_rate: number('Pay per day.'),
    monthly_wage: number('Fixed monthly wage, for someone not paid by the day.'),
    statutory_basic: number('Basic pay the statutory deductions are worked on.'),
  }, ['person']),
  tool('finalise_payroll', 'Lock a draft payroll once the user says it is checked and correct. Never do this '
    + 'unless they ask.', { month: MONTH }),
];

module.exports = { SCHEMAS, MonthError, parseMonth, listPayrolls, getPayroll, createPayroll, setPayrollPerson, finalisePayroll };
