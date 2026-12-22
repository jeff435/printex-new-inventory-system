-- Holiday pay, rural fare, spare parts (added after tax) and E.T lines per company.
-- Safe to run on every start.
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS holiday      BIGINT        NOT NULL DEFAULT 0;
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS holiday_days NUMERIC(5,2);
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS rural        BIGINT        NOT NULL DEFAULT 0;
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS rural_days   NUMERIC(5,2);
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS rural_rate   BIGINT        NOT NULL DEFAULT 50000;
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS spare        BIGINT        NOT NULL DEFAULT 0;
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS et_lines     JSONB         NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE payroll_employees ADD COLUMN IF NOT EXISTS rural_rate BIGINT        NOT NULL DEFAULT 50000;
