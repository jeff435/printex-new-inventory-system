'use strict';
// Payroll: lifecycle, pay calculation, timesheet and every download.
const file = require('../lib/documents');

const A = '/api/v1/payroll';

module.exports = async ({ step, set, sql }) => {
  const admin = 'super_admin';
  const secretary = 'secretary';
  // Same starting point on both copies: no saved payrolls.
  for (const database of ['printex_py', 'printex_node']) {
    sql(database, "delete from payroll_entries; delete from payroll_runs; update payroll_employees set daily_rate=0, hour_rate=15000, fare_rate=20000, fixed_wage=0, statutory_basic=0, savings=0, loan=0, status='active'");
  }
  await step('anon', 'GET', A);
  await step(secretary, 'GET', A);
  await step(secretary, 'POST', `${A}/periods`, { body: { period: '2026-11' } });
  await step(admin, 'POST', `${A}/periods`, { body: { period: '2026-13' } });
  await step(admin, 'POST', `${A}/periods`, { body: {} });
  await step(admin, 'POST', `${A}/periods`, { body: { period: '2026-11' } });
  await step(admin, 'POST', `${A}/periods`, { body: { period: '2026-11' }, name: 'again' });
  const first = await step(admin, 'GET', `${A}?period=2026-11`);
  await step(admin, 'GET', `${A}?period=bad`);
  await step(admin, 'GET', `${A}?period=2020-01`);

  // Entry ids differ between the two copies, so look them up by name.
  const lookup = (database, period, nth) => sql(database, `select e.id from payroll_entries e join payroll_employees p on p.id=e.employee_id
    where e.period='${period}' order by p.sort_order, p.name offset ${nth} limit 1`);
  const register = (period, prefix, n) => {
    for (let i = 0; i < n; i += 1) set(`${prefix}${i}`, lookup('printex_py', period, i), lookup('printex_node', period, i));
  };
  const people = first.py.data.rows.length;
  register('2026-11', 'e', people);

  // ── Filling in a person: days, rates, statutory ──────────────────────────
  const patch = (slot, body, name) => step(admin, 'PATCH', `${A}/entries/{${slot}}`, { body, name });
  await patch('e0', { daily_rate: 275000, days_worked: 22, sundays: 1, ot_hours: 6, ot_rate: 20000, et_hours: 18.5, fare_days: 2, advance: 1500000 });
  await patch('e0', { leave_days: 3, note: '  on  leave  ', paid: true }, 'paid on a draft');
  await patch('e0', { statutory_basic: 3000000 }, 'statutory');
  await patch('e1', { statutory_basic: 15000000, wages: 15000000 }, 'high earner');
  await patch('e2', { statutory_basic: 90000000, wages: 90000000 }, 'top PAYE band');
  await patch('e2', { statutory_basic: 900000, wages: 900050, savings: 125 }, 'minimum SHIF, half shilling');
  await patch('e3', { daily_rate: 33333, days_worked: 7.5, sundays: 0.5, ot_hours: 2.5, ot_rate: 12345, et_hours: 1.25, hour_rate: 10101, fare_days: 2.25, loan: 99 }, 'awkward decimals');
  await patch('e3', { days_worked: null, wages: 12345 }, 'typed amount');
  await patch('e3', { name: '  Renamed   Person ', phone: ' 0700 1 ' });
  await patch('e3', { paid: false });
  await patch('e3', { advance: -1 }, 'negative');
  await patch('e3', { days_worked: 40, name: '' }, 'too big');
  await patch('e3', {}, 'nothing');
  await step(secretary, 'PATCH', `${A}/entries/{e0}`, { body: { advance: 1 } });
  await step(admin, 'PATCH', `${A}/entries/00000000-0000-0000-0000-000000000000`, { body: { advance: 1 } });

  // ── Timesheet ────────────────────────────────────────────────────────────
  const sheet = (changes, name) => step(admin, 'PATCH', `${A}/periods/2026-11/timesheet`, { body: { changes }, name });
  const day = (slot, d, extra) => ({ entry_id: `{${slot}}`, day: d, ...extra });
  const changes = [];
  for (let d = 2; d <= 28; d += 1) changes.push(day('e0', d, { mark: 'P', time_in: '08:00', time_out: '17:00' }));
  changes.push(day('e0', 1, { time_in: '09:00', time_out: '13:00' }), // a Sunday
    day('e0', 2, { time_in: '08:00', time_out: '19:30', work: '  Replaced the   gripper bars on the Heidelberg SM74 at Press Masters, then cleaned and adjusted the suction cups and tested the feeder.  ' }),
    day('e0', 3, { mark: 'L', time_in: '08:00' }), day('e0', 4, { mark: 'P', time_in: '22:00', time_out: '06:00' }),
    day('e0', 5, { mark: 'A', work: 'No call <b> & "quotes"' }), day('e0', 6, { hours: 2.5 }), day('e0', 7, { mark: 'P' }),
    day('e0', 9, { mark: 'P', time_in: '08:10', time_out: '17:55' }),
    day('e1', 2, { mark: 'P', work: 'Stock count' }), day('e1', 8, { mark: 'P', time_in: '07:45', time_out: '12:45' }),
    day('e2', 3, { mark: 'L' }), day('e2', 10, {}));
  await sheet(changes);
  await sheet([day('e0', 28, {})], 'clear a day');
  await sheet([day('e0', 31, { mark: 'P' })], 'no 31st');
  await sheet([day('e0', 1, { mark: 'X', time_in: '8:00', hours: 30 })], 'bad values');
  await sheet([], 'empty');
  await step(admin, 'PATCH', `${A}/periods/2026-11/timesheet/rules`, { body: { day_hours: 0, break_hours: 9 } });
  await step(admin, 'GET', `${A}?period=2026-11`, { name: 'after timesheet' });
  await step(admin, 'POST', `${A}/periods/2026-11/timesheet/apply`);
  await step(admin, 'GET', `${A}?period=2026-11`, { name: 'after apply' });
  await step(admin, 'PATCH', `${A}/periods/2026-11/timesheet/rules`, { body: { day_hours: 8.5, break_hours: 0.75 } });
  await step(admin, 'POST', `${A}/periods/2026-11/timesheet/apply`, { name: 'new rule' });
  await step(secretary, 'GET', `${A}?period=2026-11`, { name: 'secretary sees' });

  // ── Add and remove people ────────────────────────────────────────────────
  await step(admin, 'POST', `${A}/employees`, { body: { period: '2026-11', name: '   ' } });
  await step(admin, 'POST', `${A}/employees`, { body: { period: '2026-11', name: 'ZZ  New  Hand', phone: ' 0711 ', daily_rate: 120000, days_worked: 3 }, save: { newperson: 'employee_id' } });
  register('2026-11', 'e', people + 1);
  await step(admin, 'POST', `${A}/employees`, { body: { period: '2026-11', name: 'zz new hand' }, name: 'already there' });
  await step(admin, 'DELETE', `${A}/entries/{e3}?leaver=false`);
  await step(admin, 'DELETE', `${A}/entries/{e2}?leaver=true`);
  await step(admin, 'GET', `${A}?period=2026-11`, { name: 'after removals' });

  // ── Documents (draft) ────────────────────────────────────────────────────
  const get = (as, url, label) => step(as, 'GET', url, file(label));
  await get(secretary, `${A}/export/pdf?period=2026-11`, 'payroll-pdf');
  await get(secretary, `${A}/export/excel?period=2026-11`, 'payroll-xlsx');
  await get(secretary, `${A}/entries/{e0}/payslip`, 'payslip-pdf');
  await get(secretary, `${A}/entries/{e1}/payslip`, 'payslip2-pdf');
  await get(secretary, `${A}/timesheet/pdf?period=2026-11`, 'timesheet-all-pdf');
  await get(secretary, `${A}/timesheet/excel?period=2026-11`, 'timesheet-all-xlsx');
  await get(secretary, `${A}/timesheet/pdf?period=2026-11&entry_id={e0}`, 'timesheet-one-pdf');
  await get(secretary, `${A}/timesheet/excel?period=2026-11&entry_id={e0}`, 'timesheet-one-xlsx');
  await step(secretary, 'GET', `${A}/timesheet/pdf?period=2026-11&entry_id=nobody`);
  await step(secretary, 'GET', `${A}/export/pdf?period=2020-01`);
  await step(secretary, 'GET', `${A}/export/pdf`);
  // Loans and savings across the saved months.
  await step(secretary, 'GET', `${A}/ledger?kind=loan`);
  await step(secretary, 'GET', `${A}/ledger?kind=savings`);
  await get(secretary, `${A}/ledger/pdf?kind=loan`, 'loans-pdf');
  await get(secretary, `${A}/ledger/excel?kind=loan`, 'loans-xlsx');
  await get(secretary, `${A}/ledger/pdf?kind=savings`, 'savings-pdf');
  await get(secretary, `${A}/ledger/excel?kind=savings`, 'savings-xlsx');
  await step(secretary, 'GET', `${A}/ledger?kind=other`);
  await step(secretary, 'GET', `${A}/ledger/pdf?kind=loan&employee_id=nobody`);

  // ── Month lifecycle ──────────────────────────────────────────────────────
  await step(admin, 'POST', `${A}/periods/2026-11/paid`, { name: 'before finalise' });
  await step(admin, 'POST', `${A}/periods/2026-11/finalise`);
  await step(admin, 'PATCH', `${A}/entries/{e0}`, { body: { advance: 5 }, name: 'locked' });
  await sheet([day('e0', 2, { mark: 'A' })], 'locked');
  await step(admin, 'POST', `${A}/periods/2026-11/timesheet/apply`, { name: 'locked' });
  await step(admin, 'POST', `${A}/periods/2026-11/reset`, { name: 'locked' });
  await step(admin, 'PATCH', `${A}/entries/{e1}`, { body: { paid: true }, name: 'paid when final' });
  await step(admin, 'POST', `${A}/periods/2026-11/paid`);
  await step(admin, 'GET', `${A}?period=2026-11`, { name: 'final' });
  await get(secretary, `${A}/export/pdf?period=2026-11`, 'final-pdf');
  await get(secretary, `${A}/entries/{e0}/payslip`, 'paid-payslip-pdf');
  await step(admin, 'POST', `${A}/periods/2026-11/reopen`);
  await step(admin, 'PATCH', `${A}/periods/2026-11`, { body: { period: '2026-10' } });
  await step(admin, 'GET', `${A}?period=2026-10`, { name: 'moved' });
  await step(admin, 'POST', `${A}/periods`, { body: { period: '2026-12' }, name: 'rates carried over' });
  await step(admin, 'GET', `${A}?period=2026-12`);
  await get(secretary, `${A}/export/excel?period=2026-12`, 'empty-xlsx');
  await get(secretary, `${A}/export/pdf?period=2026-12`, 'empty-pdf');
  await step(admin, 'PATCH', `${A}/periods/2026-12`, { body: { period: '2026-10' }, name: 'taken' });
  await step(admin, 'POST', `${A}/periods/2026-12/timesheet/apply`, { name: 'nothing marked' });
  await step(admin, 'POST', `${A}/periods/2026-10/reset`);
  await step(admin, 'DELETE', `${A}/periods/2026-12`);
  await step(admin, 'DELETE', `${A}/periods/2026-12`, { name: 'gone' });
  await step(admin, 'GET', `${A}?period=2026-10`, { name: 'end' });

  // The stored pay and rates must match too.
  for (const [label, query] of [
    ['entries', `select p.name, e.period, e.et, e.ot, e.wages, e.fare, e.nssf, e.paye, e.advance, e.days_worked, e.sundays, e.ot_hours, e.ot_rate, e.et_hours, e.leave_days, e.timesheet::text
      from payroll_entries e join payroll_employees p on p.id=e.employee_id order by 1,2`],
    ['staff list', `select name, phone, status, daily_rate, hour_rate, ot_rate, fare_rate, fixed_wage, statutory_basic, savings, loan from payroll_employees order by name`],
  ]) {
    const [a, b] = [sql('printex_py', query), sql('printex_node', query)];
    console.log(a === b ? `  stored ${label} identical` : `DIFF stored ${label}\n${a}\n--\n${b}`);
  }
};
