-- November 2026 payroll, typed in from the sheet 'WAGES NOVEMBER 2026'. Run once in the Supabase SQL editor.
-- Creates the month as a DRAFT (not finalised). A person already on the staff list (matched by name) is reused; a new one is added.
-- Amounts are typed straight in, exactly as on the sheet (money in cents). If November is already FINAL, nothing is changed.
BEGIN;
INSERT INTO payroll_runs (period, status) VALUES ('2026-11', 'draft') ON CONFLICT (period) DO NOTHING;
INSERT INTO payroll_employees (name, phone) SELECT 'Paul Wambua', '0726003422' WHERE NOT EXISTS (SELECT 1 FROM payroll_employees WHERE lower(trim(name)) = lower('Paul Wambua'));
INSERT INTO payroll_entries (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye)
SELECT e.id, '2026-11', 1265000, 825000, 5775000, 49500, 198000, 90800, 2600000, 300000, 140400
  FROM payroll_employees e WHERE lower(trim(e.name)) = lower('Paul Wambua') AND (SELECT status FROM payroll_runs WHERE period = '2026-11') <> 'final'
ON CONFLICT (employee_id, period) DO UPDATE SET et = EXCLUDED.et, ot = EXCLUDED.ot, wages = EXCLUDED.wages, housing_levy = EXCLUDED.housing_levy, nssf = EXCLUDED.nssf, shif = EXCLUDED.shif, advance = EXCLUDED.advance, savings = EXCLUDED.savings, paye = EXCLUDED.paye;
INSERT INTO payroll_employees (name, phone) SELECT 'Jackson Musyoka', '0717125392' WHERE NOT EXISTS (SELECT 1 FROM payroll_employees WHERE lower(trim(name)) = lower('Jackson Musyoka'));
INSERT INTO payroll_entries (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye)
SELECT e.id, '2026-11', 0, 0, 6000000, 45000, 180000, 82500, 1140000, 300000, 73100
  FROM payroll_employees e WHERE lower(trim(e.name)) = lower('Jackson Musyoka') AND (SELECT status FROM payroll_runs WHERE period = '2026-11') <> 'final'
ON CONFLICT (employee_id, period) DO UPDATE SET et = EXCLUDED.et, ot = EXCLUDED.ot, wages = EXCLUDED.wages, housing_levy = EXCLUDED.housing_levy, nssf = EXCLUDED.nssf, shif = EXCLUDED.shif, advance = EXCLUDED.advance, savings = EXCLUDED.savings, paye = EXCLUDED.paye;
INSERT INTO payroll_employees (name, phone) SELECT 'Wycliffe Muendo', '0746755536' WHERE NOT EXISTS (SELECT 1 FROM payroll_employees WHERE lower(trim(name)) = lower('Wycliffe Muendo'));
INSERT INTO payroll_entries (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye)
SELECT e.id, '2026-11', 0, 0, 4180000, 33000, 132000, 60500, 1300000, 200000, 0
  FROM payroll_employees e WHERE lower(trim(e.name)) = lower('Wycliffe Muendo') AND (SELECT status FROM payroll_runs WHERE period = '2026-11') <> 'final'
ON CONFLICT (employee_id, period) DO UPDATE SET et = EXCLUDED.et, ot = EXCLUDED.ot, wages = EXCLUDED.wages, housing_levy = EXCLUDED.housing_levy, nssf = EXCLUDED.nssf, shif = EXCLUDED.shif, advance = EXCLUDED.advance, savings = EXCLUDED.savings, paye = EXCLUDED.paye;
INSERT INTO payroll_employees (name, phone) SELECT 'Maureen Mukami', '0745206481' WHERE NOT EXISTS (SELECT 1 FROM payroll_employees WHERE lower(trim(name)) = lower('Maureen Mukami'));
INSERT INTO payroll_entries (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye)
SELECT e.id, '2026-11', 1350400, 647400, 3150000, 22500, 90000, 41300, 1000000, 200000, 0
  FROM payroll_employees e WHERE lower(trim(e.name)) = lower('Maureen Mukami') AND (SELECT status FROM payroll_runs WHERE period = '2026-11') <> 'final'
ON CONFLICT (employee_id, period) DO UPDATE SET et = EXCLUDED.et, ot = EXCLUDED.ot, wages = EXCLUDED.wages, housing_levy = EXCLUDED.housing_levy, nssf = EXCLUDED.nssf, shif = EXCLUDED.shif, advance = EXCLUDED.advance, savings = EXCLUDED.savings, paye = EXCLUDED.paye;
INSERT INTO payroll_employees (name, phone) SELECT 'Simon Njiru', '0723365470' WHERE NOT EXISTS (SELECT 1 FROM payroll_employees WHERE lower(trim(name)) = lower('Simon Njiru'));
INSERT INTO payroll_entries (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye)
SELECT e.id, '2026-11', 0, 0, 4200000, 0, 0, 0, 1000000, 500000, 0
  FROM payroll_employees e WHERE lower(trim(e.name)) = lower('Simon Njiru') AND (SELECT status FROM payroll_runs WHERE period = '2026-11') <> 'final'
ON CONFLICT (employee_id, period) DO UPDATE SET et = EXCLUDED.et, ot = EXCLUDED.ot, wages = EXCLUDED.wages, housing_levy = EXCLUDED.housing_levy, nssf = EXCLUDED.nssf, shif = EXCLUDED.shif, advance = EXCLUDED.advance, savings = EXCLUDED.savings, paye = EXCLUDED.paye;
INSERT INTO payroll_employees (name, phone) SELECT 'Brian Imboto', '0726121409' WHERE NOT EXISTS (SELECT 1 FROM payroll_employees WHERE lower(trim(name)) = lower('Brian Imboto'));
INSERT INTO payroll_entries (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye)
SELECT e.id, '2026-11', 646000, 915000, 5565000, 45000, 180000, 82500, 1100000, 300000, 73100
  FROM payroll_employees e WHERE lower(trim(e.name)) = lower('Brian Imboto') AND (SELECT status FROM payroll_runs WHERE period = '2026-11') <> 'final'
ON CONFLICT (employee_id, period) DO UPDATE SET et = EXCLUDED.et, ot = EXCLUDED.ot, wages = EXCLUDED.wages, housing_levy = EXCLUDED.housing_levy, nssf = EXCLUDED.nssf, shif = EXCLUDED.shif, advance = EXCLUDED.advance, savings = EXCLUDED.savings, paye = EXCLUDED.paye;
INSERT INTO payroll_employees (name, phone) SELECT 'Josephine Musyoki', '0719886846' WHERE NOT EXISTS (SELECT 1 FROM payroll_employees WHERE lower(trim(name)) = lower('Josephine Musyoki'));
INSERT INTO payroll_entries (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye)
SELECT e.id, '2026-11', 900300, 603800, 2940000, 22500, 90000, 41300, 1000000, 200000, 0
  FROM payroll_employees e WHERE lower(trim(e.name)) = lower('Josephine Musyoki') AND (SELECT status FROM payroll_runs WHERE period = '2026-11') <> 'final'
ON CONFLICT (employee_id, period) DO UPDATE SET et = EXCLUDED.et, ot = EXCLUDED.ot, wages = EXCLUDED.wages, housing_levy = EXCLUDED.housing_levy, nssf = EXCLUDED.nssf, shif = EXCLUDED.shif, advance = EXCLUDED.advance, savings = EXCLUDED.savings, paye = EXCLUDED.paye;
INSERT INTO payroll_employees (name, phone) SELECT 'Telvin Gitonga', '0797346225' WHERE NOT EXISTS (SELECT 1 FROM payroll_employees WHERE lower(trim(name)) = lower('Telvin Gitonga'));
INSERT INTO payroll_entries (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye)
SELECT e.id, '2026-11', 0, 0, 2600000, 0, 0, 0, 500000, 200000, 0
  FROM payroll_employees e WHERE lower(trim(e.name)) = lower('Telvin Gitonga') AND (SELECT status FROM payroll_runs WHERE period = '2026-11') <> 'final'
ON CONFLICT (employee_id, period) DO UPDATE SET et = EXCLUDED.et, ot = EXCLUDED.ot, wages = EXCLUDED.wages, housing_levy = EXCLUDED.housing_levy, nssf = EXCLUDED.nssf, shif = EXCLUDED.shif, advance = EXCLUDED.advance, savings = EXCLUDED.savings, paye = EXCLUDED.paye;
INSERT INTO payroll_employees (name, phone) SELECT 'Nevis Fundi', '0797626382' WHERE NOT EXISTS (SELECT 1 FROM payroll_employees WHERE lower(trim(name)) = lower('Nevis Fundi'));
INSERT INTO payroll_entries (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye)
SELECT e.id, '2026-11', 0, 0, 0, 0, 0, 0, 0, 200000, 0
  FROM payroll_employees e WHERE lower(trim(e.name)) = lower('Nevis Fundi') AND (SELECT status FROM payroll_runs WHERE period = '2026-11') <> 'final'
ON CONFLICT (employee_id, period) DO UPDATE SET et = EXCLUDED.et, ot = EXCLUDED.ot, wages = EXCLUDED.wages, housing_levy = EXCLUDED.housing_levy, nssf = EXCLUDED.nssf, shif = EXCLUDED.shif, advance = EXCLUDED.advance, savings = EXCLUDED.savings, paye = EXCLUDED.paye;
INSERT INTO payroll_employees (name, phone) SELECT 'Juliet Wambeti', '0711483132' WHERE NOT EXISTS (SELECT 1 FROM payroll_employees WHERE lower(trim(name)) = lower('Juliet Wambeti'));
INSERT INTO payroll_entries (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye)
SELECT e.id, '2026-11', 0, 0, 0, 0, 0, 0, 0, 200000, 0
  FROM payroll_employees e WHERE lower(trim(e.name)) = lower('Juliet Wambeti') AND (SELECT status FROM payroll_runs WHERE period = '2026-11') <> 'final'
ON CONFLICT (employee_id, period) DO UPDATE SET et = EXCLUDED.et, ot = EXCLUDED.ot, wages = EXCLUDED.wages, housing_levy = EXCLUDED.housing_levy, nssf = EXCLUDED.nssf, shif = EXCLUDED.shif, advance = EXCLUDED.advance, savings = EXCLUDED.savings, paye = EXCLUDED.paye;
INSERT INTO payroll_employees (name, phone) SELECT 'James Gakinya', '0713088145' WHERE NOT EXISTS (SELECT 1 FROM payroll_employees WHERE lower(trim(name)) = lower('James Gakinya'));
INSERT INTO payroll_entries (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye)
SELECT e.id, '2026-11', 0, 0, 0, 54000, 216000, 99000, 0, 1500000, 207800
  FROM payroll_employees e WHERE lower(trim(e.name)) = lower('James Gakinya') AND (SELECT status FROM payroll_runs WHERE period = '2026-11') <> 'final'
ON CONFLICT (employee_id, period) DO UPDATE SET et = EXCLUDED.et, ot = EXCLUDED.ot, wages = EXCLUDED.wages, housing_levy = EXCLUDED.housing_levy, nssf = EXCLUDED.nssf, shif = EXCLUDED.shif, advance = EXCLUDED.advance, savings = EXCLUDED.savings, paye = EXCLUDED.paye;
COMMIT;
-- Check: 11 people, gross 415629, advance 96400, savings 41000. The Payroll page then shows amount due 279,501 in total.
SELECT count(*) AS people, sum(et+ot+wages)/100 AS gross, sum(advance)/100 AS advance, sum(savings)/100 AS savings FROM payroll_entries WHERE period = '2026-11';
