-- The hours rule each month's timesheet is worked out with: a normal day, and
-- the unpaid break taken off any day longer than five hours.
ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS day_hours NUMERIC(4,2) NOT NULL DEFAULT 8;
ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS break_hours NUMERIC(4,2) NOT NULL DEFAULT 1;
