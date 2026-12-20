-- Overtime hours as a separate line on the pay: O.T = Sundays x day rate x 2,
-- plus overtime hours x the person's O.T rate. Existing lines have no overtime
-- hours (ot_hours stays empty), so their O.T amount is unchanged.
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS ot_hours NUMERIC(6,2);
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS ot_rate BIGINT NOT NULL DEFAULT 15000;
ALTER TABLE payroll_employees ADD COLUMN IF NOT EXISTS ot_rate BIGINT NOT NULL DEFAULT 15000;
