-- Daily timesheet for each person's payroll month: {"3": {"m": "P", "h": 2}}
-- keyed by day of the month. m is P (present), L (leave) or A (absent); h is extra hours.
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS timesheet JSONB NOT NULL DEFAULT '{}'::jsonb;
