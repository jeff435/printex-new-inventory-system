-- O.T is now overtime hours x an O.T rate, instead of Sundays x day rate x 2.
-- The old sundays column is kept so months already saved still hold their O.T
-- amount; those lines are left as they were (ot_hours stays empty on them).
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS ot_hours NUMERIC(6,2);
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS ot_rate BIGINT NOT NULL DEFAULT 15000;
ALTER TABLE payroll_employees ADD COLUMN IF NOT EXISTS ot_rate BIGINT NOT NULL DEFAULT 15000;
