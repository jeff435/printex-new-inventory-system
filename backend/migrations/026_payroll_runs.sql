-- Each month's payroll is a saved record: a draft that can be changed, reset or
-- deleted, until it is finalised. Leave days are recorded per person per month,
-- and each person's standing pay settings are kept for the next payroll.
CREATE TABLE IF NOT EXISTS payroll_runs (
    period        CHAR(7) PRIMARY KEY,                    -- 'YYYY-MM'
    status        VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'final')),
    finalised_at  TIMESTAMPTZ,
    finalised_by  VARCHAR(120),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS leave_days NUMERIC(4,1) NOT NULL DEFAULT 0;

ALTER TABLE payroll_employees
    ADD COLUMN IF NOT EXISTS daily_rate      BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS hour_rate       BIGINT NOT NULL DEFAULT 15000,
    ADD COLUMN IF NOT EXISTS fare_rate       BIGINT NOT NULL DEFAULT 20000,
    ADD COLUMN IF NOT EXISTS fixed_wage      BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS statutory_basic BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS savings         BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS loan            BIGINT NOT NULL DEFAULT 0;

-- Once only: clear the sample pay figures that were loaded from the reference
-- sheet and slip. The staff list stays.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM app_settings WHERE key = 'payroll_figures_cleared') THEN
        RETURN;
    END IF;

    DELETE FROM payroll_entries;
    DELETE FROM payroll_runs;
    -- Leave is now recorded on each month's payroll, not on the person.
    UPDATE payroll_employees SET status = 'active' WHERE status = 'on_leave';

    INSERT INTO app_settings (key, value) VALUES ('payroll_figures_cleared', '1');
END $$;

INSERT INTO payroll_runs (period)
SELECT DISTINCT period FROM payroll_entries
ON CONFLICT (period) DO NOTHING;
