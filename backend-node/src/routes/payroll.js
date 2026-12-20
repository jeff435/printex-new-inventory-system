'use strict';
// Port of backend/app/payroll/router.py. A month's payroll is a draft until it
// is finalised, then locked until reopened. Staff view and export; only a
// director or the super admin changes anything.
const db = require('../db');
const v = require('../validate');
const { HttpError } = require('../errors');
const { sendFile } = require('../http');
const { XLSX_TYPE } = require('../lib/xlsx');
const calc = require('../payroll/calc');
const exportsLib = require('../payroll/exports');
const timesheet = require('../payroll/timesheet');
const ledgerLib = require('../payroll/ledger');

const {
  MONEY_FIELDS, QUANTITIES, RATES, HOUR_RATE, OT_RATE, FARE_RATE, calculate, figures, daysIn, sheetTotals,
} = calc;

const PERIOD = '^20\\d{2}-(0[1-9]|1[0-2])$';
const MAX_CENTS = 10000000000; // KSh 100 million: anything above is a typing mistake
const SUMMED = [...MONEY_FIELDS, 'total', 'deductions', 'amount_due', 'leave_days'];
const CLOCK = '^([01]\\d|2[0-3]):[0-5]\\d$';
const today = () => new Date().toISOString().slice(0, 10);

// Entry rows with the person's name and phone, in staff-list order.
async function entries(conn, period, { lock = false, id } = {}) {
  const where = db.where();
  if (period) where.add('e.period = ?', period);
  if (id) where.add('e.id = ?', id);
  return conn.q(`SELECT e.*, p.name AS employee_name, p.phone AS employee_phone
    FROM payroll_entries e JOIN payroll_employees p ON p.id = e.employee_id ${where}
    ORDER BY p.sort_order, p.name${lock ? ' FOR UPDATE OF e' : ''}`, where.params);
}

const row = (e) => ({
  entry_id: e.id, employee_id: e.employee_id, period: e.period,
  name: e.employee_name, phone: e.employee_phone,
  paid_on: e.paid_on || null, note: e.note,
  timesheet: e.timesheet || {},
  ...figures(e),
});

const totals = (rows) => Object.fromEntries(SUMMED.map((f) => [f, rows.reduce((n, r) => n + r[f], 0)]));

function summary(run, rows) {
  const t = totals(rows);
  // Where gross pay went, counting only people with pay, so the parts add up.
  const paid = rows.filter((r) => r.total > 0);
  const advance = paid.reduce((n, r) => n + r.advance + r.loan, 0);
  const savings = paid.reduce((n, r) => n + r.savings, 0);
  return {
    period: run.period, status: run.status, finalised_by: run.finalised_by,
    finalised_at: run.finalised_at || null,
    people: rows.length, gross: t.total, net: t.amount_due,
    deducted: t.total - t.amount_due,
    advance, savings,
    statutory: t.total - t.amount_due - advance - savings,
    created_at: run.created_at || null,
    day_hours: Number(run.day_hours), break_hours: Number(run.break_hours),
    on_leave: rows.filter((r) => r.leave_days > 0).length, leave_days: t.leave_days,
    unpaid: rows.filter((r) => r.total > 0 && !r.paid_on).length,
  };
}

const getRun = (conn, period) => conn.one('SELECT * FROM payroll_runs WHERE period = $1', [period]);

async function requireRun(conn, period) {
  const run = await getRun(conn, period);
  if (!run) throw new HttpError(404, 'There is no payroll for that month.');
  return run;
}
// A draft only; the row is locked so it cannot be finalised mid-change.
async function requireDraft(conn, period) {
  const run = await conn.one('SELECT * FROM payroll_runs WHERE period = $1 FOR UPDATE', [period]);
  if (!run) throw new HttpError(404, 'There is no payroll for that month.');
  if (run.status === 'final') throw new HttpError(409, 'This payroll is finalised. Reopen it to make changes.');
  return run;
}
async function entryOr404(conn, id) {
  const [entry] = await entries(conn, null, { id });
  if (!entry) throw new HttpError(404, 'That payroll line no longer exists.');
  return entry;
}

// A blank month for one person, carrying their standing pay settings.
function newLine(person, period) {
  const byDay = Boolean(Number(person.daily_rate));
  return calculate({
    employee_id: person.id, period,
    daily_rate: Number(person.daily_rate || 0), hour_rate: Number(person.hour_rate), fare_rate: Number(person.fare_rate),
    ot_rate: person.ot_rate === null || person.ot_rate === undefined ? OT_RATE : Number(person.ot_rate),
    days_worked: byDay ? 0 : null, sundays: byDay ? 0 : null, ot_hours: byDay ? 0 : null,
    wages: byDay ? 0 : Number(person.fixed_wage || 0),
    statutory_basic: Number(person.statutory_basic || 0), loan: Number(person.loan || 0), savings: Number(person.savings || 0),
    leave_days: 0,
  });
}

// Keep the person's latest rates for the next payroll. Editing an older month
// does not overwrite newer settings.
async function remember(conn, e, personId) {
  const { n } = await conn.one('SELECT count(*) AS n FROM payroll_entries WHERE employee_id = $1 AND period > $2', [personId, e.period]);
  if (n) return;
  const person = await conn.get('payroll_employees', personId);
  await conn.update('payroll_employees', person, {
    daily_rate: Number(e.daily_rate || 0),
    hour_rate: e.hour_rate === null || e.hour_rate === undefined ? HOUR_RATE : Number(e.hour_rate),
    fare_rate: e.fare_rate === null || e.fare_rate === undefined ? FARE_RATE : Number(e.fare_rate),
    ot_rate: e.ot_rate === null || e.ot_rate === undefined ? OT_RATE : Number(e.ot_rate),
    fixed_wage: Number(e.daily_rate) ? 0 : Number(e.wages || 0),
    statutory_basic: Number(e.statutory_basic || 0),
    savings: Number(e.savings || 0),
    loan: Number(e.loan || 0),
  });
}

async function fill(conn, period) {
  const people = await conn.q("SELECT * FROM payroll_employees WHERE status <> 'left' ORDER BY sort_order");
  if (!people.length) throw new HttpError(400, 'There is nobody on the staff list. Add a person first.');
  for (const person of people) await conn.insert('payroll_entries', newLine(person, period));
  return people.length;
}

// Columns the calculation may have changed on a stored line.
const CALCULATED = [...MONEY_FIELDS, ...RATES, ...QUANTITIES, 'leave_days', 'note', 'paid_on', 'timesheet'];
const saveLine = (conn, stored, next) => conn.update('payroll_entries', stored,
  Object.fromEntries(CALCULATED.filter((k) => next[k] !== undefined).map((k) => [k, next[k]])));

// One day, as it should now read. Everything empty clears the day.
function cellFrom(c) {
  const work = (c.work || '').split(/\s+/).filter(Boolean).join(' ');
  let { mark } = c;
  // Times mean they were there; someone on leave or absent has no hours.
  if (!mark && (c.time_in || c.time_out || c.hours)) mark = 'P';
  const here = mark === 'P';
  const pairs = [['m', mark], ['in', here && c.time_in], ['out', here && c.time_out], ['h', here && c.hours], ['w', work]];
  return Object.fromEntries(pairs.filter(([, value]) => value));
}

const amount = v.opt(v.int({ ge: 0, le: MAX_CENTS }));
const quantity = (max) => v.opt(v.float({ ge: 0, le: max }));
const FIGURES = {
  et: amount, ot: amount, wages: amount, fare: amount, housing_levy: amount, nssf: amount, shif: amount,
  advance: amount, loan: amount, savings: amount, paye: amount,
  days_worked: quantity(31), sundays: quantity(5), ot_hours: quantity(744), et_hours: quantity(744), fare_days: quantity(31),
  daily_rate: amount, hour_rate: amount, ot_rate: amount, fare_rate: amount, statutory_basic: amount, leave_days: quantity(31),
};
const periodField = v.str({ pattern: PERIOD });
// The fields the request actually contained (Pydantic's exclude_unset).
const sentOnly = (req, data) => Object.fromEntries(Object.entries(data).filter(([k]) => Object.prototype.hasOwnProperty.call(req.body, k)));

async function exportData(period) {
  const run = await requireRun(db, period);
  return [run, (await entries(db, period)).map(row)];
}

// [name, timesheet totals] for everyone, or null while nothing is filled in.
function hoursFor(run, rows) {
  if (!rows.some((r) => Object.keys(r.timesheet).length)) return null;
  return rows.map((r) => [r.name, sheetTotals(r.timesheet, run.period, Number(run.day_hours), Number(run.break_hours))]);
}

async function timesheetFile(req, res, kind) {
  const { period, entry_id: entryId } = v.query(req, { period: periodField, entry_id: v.opt(v.str({ maxLength: 40 })) });
  let [run, rows] = await exportData(period);
  let name = `printex-timesheet-${period}`;
  if (entryId) {
    rows = rows.filter((r) => r.entry_id === entryId);
    if (!rows.length) throw new HttpError(404, 'That person is not on this payroll.');
    name += `-${rows[0].name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'person'}`;
  }
  const args = [rows, period, run.status !== 'final', Number(run.day_hours), Number(run.break_hours), !entryId];
  if (kind === 'pdf') sendFile(res, await timesheet.renderPdf(...args), 'application/pdf', `${name}.pdf`);
  else sendFile(res, await timesheet.renderExcel(...args), XLSX_TYPE, `${name}.xlsx`);
}

const KIND = '^(loan|savings)$';

// What was deducted for loans or savings, per person and per saved month.
async function ledgerFor(kind) {
  const status = Object.fromEntries((await db.q('SELECT period, status FROM payroll_runs')).map((run) => [run.period, run.status]));
  const rows = (await entries(db))
    .filter((e) => status[e.period] !== undefined)
    .map((e) => ({
      employee_id: e.employee_id, name: e.employee_name, phone: e.employee_phone, period: e.period, amount: Number(e[kind] || 0),
    }));
  return ledgerLib.buildLedger(kind, rows, status);
}

// Everyone's sheet, or one person's statement when employee_id is given.
async function ledgerFile(req, res, asPdf) {
  const { kind, employee_id: employeeId } = v.query(req, { kind: v.str({ pattern: KIND }), employee_id: v.opt(v.str({ maxLength: 40 })) });
  const data = await ledgerFor(kind);
  let who = null;
  let name = `printex-${ledgerLib.KINDS[kind].toLowerCase()}`;
  if (employeeId) {
    who = data.people.find((p) => p.employee_id === employeeId) || null;
    if (!who) throw new HttpError(404, `That person has no ${ledgerLib.KINDS[kind].toLowerCase()} on record.`);
    name += `-${who.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'person'}`;
  }
  if (asPdf) sendFile(res, await ledgerLib.renderPdf(data, who), 'application/pdf', `${name}.pdf`);
  else sendFile(res, await ledgerLib.renderExcel(data, who), XLSX_TYPE, `${name}.xlsx`);
}

module.exports = (r) => {
  r.get('/payroll/ledger', 'secretary', async (req) => {
    const { kind } = v.query(req, { kind: v.str({ pattern: KIND }) });
    return ledgerFor(kind);
  });
  r.get('/payroll/ledger/pdf', 'secretary', (req, res) => ledgerFile(req, res, true));
  r.get('/payroll/ledger/excel', 'secretary', (req, res) => ledgerFile(req, res, false));

  r.get('/payroll', 'secretary', async (req) => {
    const { period } = v.query(req, { period: v.opt(v.str({ pattern: PERIOD })) });
    const byMonth = new Map();
    for (const e of await entries(db)) {
      if (!byMonth.has(e.period)) byMonth.set(e.period, []);
      byMonth.get(e.period).push(row(e));
    }
    const runs = await db.q('SELECT * FROM payroll_runs ORDER BY period DESC');
    const saved = runs.map((run) => summary(run, byMonth.get(run.period) || []));
    const chosen = saved.find((s) => s.period === period) || null;
    const rows = chosen ? byMonth.get(period) || [] : [];
    return { payrolls: saved, current: chosen, rows, totals: totals(rows) };
  });

  // A new draft with everyone on the staff list.
  r.post('/payroll/periods', 'secretary', async (req) => {
    const { period } = v.body(req, { period: periodField });
    const exists = () => new HttpError(409, 'That month already has a payroll. Open it from the list.');
    if (await getRun(db, period)) throw exists();
    try {
      const people = await db.tx(async (t) => {
        await t.insert('payroll_runs', { period });
        return fill(t, period);
      });
      return { period, people };
    } catch (e) {
      if (e.code === '23505') throw exists(); // created by someone else just now
      throw e;
    }
  }, { status: 201 });

  // File a draft under a different month.
  r.patch('/payroll/periods/:period', 'secretary', async (req) => {
    const { period: next } = v.body(req, { period: periodField });
    const { period } = req.params;
    await db.tx(async (t) => {
      await requireDraft(t, period);
      if (await getRun(t, next)) throw new HttpError(409, 'That month already has a payroll.');
      await t.q('UPDATE payroll_entries SET period = $1, updated_at = now() WHERE period = $2', [next, period]);
      await t.q('UPDATE payroll_runs SET period = $1, updated_at = now() WHERE period = $2', [next, period]);
    });
    return { period: next };
  });

  r.delete('/payroll/periods/:period', 'secretary', async (req) => {
    const { period } = req.params;
    await db.tx(async (t) => {
      await requireRun(t, period);
      await t.q('DELETE FROM payroll_entries WHERE period = $1', [period]);
      await t.q('DELETE FROM payroll_runs WHERE period = $1', [period]);
    });
  });

  // Start a draft again: what was typed for the month is thrown away.
  r.post('/payroll/periods/:period/reset', 'secretary', async (req) => {
    const { period } = req.params;
    const people = await db.tx(async (t) => {
      await requireDraft(t, period);
      await t.q('DELETE FROM payroll_entries WHERE period = $1', [period]);
      return fill(t, period);
    });
    return { period, people };
  });

  r.post('/payroll/periods/:period/finalise', 'secretary', async (req) => {
    const { period } = req.params;
    await db.tx(async (t) => {
      await requireDraft(t, period);
      await t.q("UPDATE payroll_runs SET status = 'final', finalised_at = now(), finalised_by = $1, updated_at = now() WHERE period = $2",
        [req.user.full_name, period]);
    });
    return { period, status: 'final' };
  });

  r.post('/payroll/periods/:period/reopen', 'secretary', async (req) => {
    const { period } = req.params;
    const run = await requireRun(db, period);
    await db.update('payroll_runs', run, { status: 'draft', finalised_at: null, finalised_by: null });
    return { period, status: 'draft' };
  });

  r.post('/payroll/periods/:period/paid', 'secretary', async (req) => {
    const { period } = req.params;
    const run = await requireRun(db, period);
    if (run.status !== 'final') throw new HttpError(409, 'Finalise the payroll before marking people as paid.');
    const ids = (await entries(db, period)).filter((e) => figures(e).total > 0 && !e.paid_on).map((e) => e.id);
    if (ids.length) await db.q('UPDATE payroll_entries SET paid_on = $1, updated_at = now() WHERE id = ANY($2::uuid[])', [today(), ids]);
    return { marked: ids.length };
  });

  r.patch('/payroll/periods/:period/timesheet', 'secretary', async (req) => {
    const { period } = req.params;
    const body = v.body(req, {
      changes: v.list(v.object({
        entry_id: v.str(), day: v.int({ ge: 1, le: 31 }), mark: v.opt(v.literal(['P', 'L', 'A'])),
        hours: v.opt(v.float({ ge: 0, le: 24 })), time_in: v.opt(v.str({ pattern: CLOCK })),
        time_out: v.opt(v.str({ pattern: CLOCK })), work: v.opt(v.str({ maxLength: 300 })),
      }), { minLength: 1, maxLength: 3000 }),
    });
    await db.tx(async (t) => {
      await requireDraft(t, period);
      const last = daysIn(period).length;
      // Locked while merging, so two quick saves cannot overwrite each other.
      const byId = new Map((await entries(t, period, { lock: true })).map((e) => [e.id, e]));
      const sheets = new Map();
      for (const change of body.changes) {
        const entry = byId.get(change.entry_id);
        if (!entry) throw new HttpError(404, 'That payroll line no longer exists.');
        if (change.day > last) throw new HttpError(422, 'That day is not in this month.');
        if (!sheets.has(entry.id)) sheets.set(entry.id, { ...(entry.timesheet || {}) });
        const cell = cellFrom(change);
        if (Object.keys(cell).length) sheets.get(entry.id)[String(change.day)] = cell;
        else delete sheets.get(entry.id)[String(change.day)];
      }
      for (const [id, sheet] of sheets) await saveLine(t, byId.get(id), { timesheet: sheet });
    });
    return { changed: body.changes.length };
  });

  // Wipe the timesheet (everyone's, or one person's) so it can be redone. The pay is not touched.
  r.delete('/payroll/periods/:period/timesheet', 'secretary', async (req) => {
    const { period } = req.params;
    const only = req.query.entry_id ? String(req.query.entry_id).slice(0, 40) : null;
    return db.tx(async (t) => {
      await requireDraft(t, period);
      const lines = await entries(t, period, { lock: true });
      if (only && !lines.some((e) => e.id === only)) throw new HttpError(404, 'That payroll line no longer exists.');
      let cleared = 0;
      for (const stored of lines) {
        if (only && stored.id !== only) continue;
        if (stored.timesheet && Object.keys(stored.timesheet).length) {
          await saveLine(t, stored, { timesheet: {} });
          cleared += 1;
        }
      }
      return { cleared };
    });
  });

  r.patch('/payroll/periods/:period/timesheet/rules', 'secretary', async (req) => {
    const body = v.body(req, { day_hours: v.float({ ge: 1, le: 24 }), break_hours: v.float({ ge: 0, le: 5 }) });
    await db.tx(async (t) => {
      const run = await requireDraft(t, req.params.period);
      await t.update('payroll_runs', run, body);
    });
    return body;
  });

  // Work out the pay from the timesheet for everyone who has anything marked.
  r.post('/payroll/periods/:period/timesheet/apply', 'secretary', async (req) => {
    const { period } = req.params;
    return db.tx(async (t) => {
      const run = await requireDraft(t, period);
      let updated = 0;
      const noRate = [];
      for (const stored of await entries(t, period, { lock: true })) {
        const sheet = stored.timesheet || {};
        if (!Object.values(sheet).some((c) => c.m)) continue;
        const sum = sheetTotals(sheet, period, Number(run.day_hours), Number(run.break_hours));
        const e = { ...stored, ...figuresInput(stored) };
        e.days_worked = sum.days;
        e.sundays = sum.sundays;
        e.leave_days = sum.leave;
        const timed = Object.values(sheet).some((c) => c.out || c.h);
        if (timed || e.et_hours !== null) e.et_hours = sum.weekday_overtime;
        calculate(e);
        await saveLine(t, stored, e);
        updated += 1;
        if (!e.daily_rate && (sum.days || sum.sundays)) noRate.push(stored.employee_name);
      }
      if (!updated) throw new HttpError(400, 'Nothing is marked on the timesheet yet.');
      return { updated, no_rate: noRate };
    });
  });

  r.get('/payroll/timesheet/pdf', 'secretary', (req, res) => timesheetFile(req, res, 'pdf'));
  r.get('/payroll/timesheet/excel', 'secretary', (req, res) => timesheetFile(req, res, 'excel'));

  r.patch('/payroll/entries/:entryId', 'secretary', async (req) => {
    const data = v.body(req, {
      ...FIGURES, paid: v.opt(v.bool()), note: v.opt(v.str({ maxLength: 300 })),
      name: v.opt(v.str({ minLength: 1, maxLength: 120 })), phone: v.opt(v.str({ maxLength: 30 })),
    });
    const sent = sentOnly(req, data);
    return db.tx(async (t) => {
      const stored = await entryOr404(t, req.params.entryId);
      const e = { ...stored, ...figuresInput(stored) };
      let personChanges = null;
      // A finalised payroll is locked; recording that someone was paid is not a change to it.
      if (Object.keys(sent).some((k) => k !== 'paid')) {
        await requireDraft(t, e.period);
        for (const f of [...MONEY_FIELDS, ...RATES]) if (sent[f] !== null && sent[f] !== undefined) e[f] = sent[f];
        for (const f of QUANTITIES) if (f in sent) e[f] = sent[f]; // null is meaningful: typed by hand
        if (sent.leave_days !== null && sent.leave_days !== undefined) e.leave_days = sent.leave_days;
        calculate(e);
        if ('note' in sent) e.note = (sent.note || '').trim() || null;
        personChanges = {};
        if (sent.name) personChanges.name = sent.name.split(/\s+/).filter(Boolean).join(' ');
        if ('phone' in sent) personChanges.phone = (sent.phone || '').trim() || null;
      }
      if (sent.paid !== null && sent.paid !== undefined) e.paid_on = sent.paid ? e.paid_on || today() : null;
      const out = row({ ...e, employee_name: personChanges?.name ?? e.employee_name,
        employee_phone: personChanges && 'phone' in personChanges ? personChanges.phone : e.employee_phone });
      await saveLine(t, stored, e);
      if (personChanges) {
        const person = await t.get('payroll_employees', stored.employee_id);
        await t.update('payroll_employees', person, personChanges);
        await remember(t, e, stored.employee_id);
      }
      return out;
    });
  });

  // Add someone to a draft, reusing a name already on the staff list.
  r.post('/payroll/employees', 'secretary', async (req) => {
    const body = v.body(req, { ...FIGURES, period: periodField, name: v.str({ minLength: 1, maxLength: 120 }), phone: v.opt(v.str({ maxLength: 30 })) });
    return db.tx(async (t) => {
      await requireDraft(t, body.period);
      const name = body.name.split(/\s+/).filter(Boolean).join(' ');
      if (!name) throw new HttpError(422, "Type the person's name.");
      let person = await t.one('SELECT * FROM payroll_employees WHERE lower(name) = $1 LIMIT 1', [name.toLowerCase()]);
      const phone = (body.phone || '').trim();
      if (person) {
        const { n } = await t.one('SELECT count(*) AS n FROM payroll_entries WHERE employee_id = $1 AND period = $2', [person.id, body.period]);
        if (n) throw new HttpError(409, `${person.name} is already on this payroll.`);
        await t.update('payroll_employees', person, { status: 'active', ...(phone ? { phone } : {}) });
      } else {
        const { last } = await t.one('SELECT coalesce(max(sort_order), 0)::int AS last FROM payroll_employees');
        person = await t.insert('payroll_employees', {
          name, sort_order: last + 1, status: 'active', hour_rate: HOUR_RATE, fare_rate: FARE_RATE, phone: phone || null,
        });
      }
      const line = newLine(person, body.period);
      const sent = sentOnly(req, body);
      for (const f of Object.keys(FIGURES)) if (sent[f] !== null && sent[f] !== undefined) line[f] = sent[f];
      calculate(line);
      const saved = await t.insert('payroll_entries', line);
      await remember(t, line, person.id);
      return { employee_id: person.id, entry_id: saved.id };
    });
  }, { status: 201 });

  // Take one person off a draft. leaver=true: they have also left the company.
  r.delete('/payroll/entries/:entryId', 'secretary', async (req) => {
    const { leaver } = v.query(req, { leaver: v.def(v.bool(), false) });
    await db.tx(async (t) => {
      const e = await entryOr404(t, req.params.entryId);
      await requireDraft(t, e.period);
      if (leaver) {
        const person = await t.get('payroll_employees', e.employee_id);
        await t.update('payroll_employees', person, { status: 'left' });
      }
      await t.q('DELETE FROM payroll_entries WHERE id = $1', [e.id]);
    });
  });

  r.get('/payroll/export/pdf', 'secretary', async (req, res) => {
    const { period } = v.query(req, { period: periodField });
    const [run, rows] = await exportData(period);
    const data = await exportsLib.payrollPdf(rows, totals(rows), period, run.status !== 'final', hoursFor(run, rows));
    sendFile(res, data, 'application/pdf', `printex-payroll-${period}.pdf`);
  });

  r.get('/payroll/export/excel', 'secretary', async (req, res) => {
    const { period } = v.query(req, { period: periodField });
    const [run, rows] = await exportData(period);
    const data = await exportsLib.payrollExcel(rows, period, run.status !== 'final', hoursFor(run, rows));
    sendFile(res, data, XLSX_TYPE, `printex-payroll-${period}.xlsx`);
  });

  r.get('/payroll/entries/:entryId/payslip', 'secretary', async (req, res) => {
    const e = await entryOr404(db, req.params.entryId);
    const run = await requireRun(db, e.period);
    const line = row(e);
    const hours = hoursFor(run, [line]);
    const data = await exportsLib.payslipPdf(line, e.period, run.status !== 'final', hours ? hours[0][1] : null);
    sendFile(res, data, 'application/pdf', `printex-payslip-${e.period}.pdf`);
  });
};

// A stored line's numbers as numbers (numeric columns arrive as text).
function figuresInput(e) {
  const out = {};
  for (const f of [...MONEY_FIELDS, ...RATES]) out[f] = Number(e[f] || 0);
  for (const f of [...QUANTITIES, 'leave_days']) out[f] = e[f] === null ? null : Number(e[f]);
  return out;
}
