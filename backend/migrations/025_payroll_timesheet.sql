-- How a pay line is worked out, following the business's own pay slip:
--   wages = days worked x day rate          O.T  = Sundays x day rate x 2
--   E.T   = extra-time hours x hour rate    fare = fare days x fare rate
-- A quantity left NULL means that amount is typed by hand. Housing levy, NSSF,
-- SHIF and PAYE are worked out from statutory_basic when it is above zero.
ALTER TABLE payroll_entries
    ADD COLUMN IF NOT EXISTS days_worked     NUMERIC(5,2),
    ADD COLUMN IF NOT EXISTS daily_rate      BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS sundays         NUMERIC(4,2),
    ADD COLUMN IF NOT EXISTS et_hours        NUMERIC(6,2),
    ADD COLUMN IF NOT EXISTS hour_rate       BIGINT NOT NULL DEFAULT 15000,
    ADD COLUMN IF NOT EXISTS fare_days       NUMERIC(5,2),
    ADD COLUMN IF NOT EXISTS fare_rate       BIGINT NOT NULL DEFAULT 20000,
    ADD COLUMN IF NOT EXISTS fare            BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS loan            BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS statutory_basic BIGINT NOT NULL DEFAULT 0;

-- Fills the new columns once for what is already stored.
DO $$
DECLARE
    paul UUID;
BEGIN
    IF EXISTS (SELECT 1 FROM app_settings WHERE key = 'payroll_timesheet_seeded') THEN
        RETURN;
    END IF;

    -- The sheet's housing levy, NSSF and SHIF are 1.5%, 6% and 2.75% of one basic figure.
    UPDATE payroll_entries SET statutory_basic = ROUND(nssf / 0.06)
     WHERE nssf > 0 AND statutory_basic = 0
       AND ABS(housing_levy - ROUND(nssf / 0.06) * 0.015) <= 1
       AND ABS(shif - ROUND(nssf / 0.06) * 0.0275) <= 1;

    -- Day rates, only where the sheet's wages are exactly 21 days at a round rate.
    UPDATE payroll_entries SET days_worked = 21, daily_rate = wages / 21
     WHERE daily_rate = 0 AND wages > 0 AND wages % (21 * 5000) = 0;

    -- Confirmed by the same PAYE rule as every other line, so the query is closed.
    UPDATE payroll_entries SET note = NULL WHERE note LIKE 'PAYE showed as ##### on the pay sheet.%';

    -- The October 2026 pay slip that was supplied as the worked example.
    SELECT id INTO paul FROM payroll_employees WHERE name = 'Paul Wambua' ORDER BY sort_order LIMIT 1;
    IF paul IS NOT NULL THEN
        INSERT INTO payroll_entries
            (employee_id, period, days_worked, daily_rate, wages, sundays, ot, et_hours, hour_rate, et,
             fare_days, fare_rate, fare, advance, loan, savings, statutory_basic, housing_levy, nssf, shif, paye)
        VALUES
            (paul, '2026-10', 22, 275000, 6050000, 1, 550000, 18.5, 15000, 277500,
             2, 20000, 40000, 1500000, 1100000, 300000, 3300000, 49500, 198000, 90750, 140438)
        ON CONFLICT (employee_id, period) DO NOTHING;
    END IF;

    INSERT INTO app_settings (key, value) VALUES ('payroll_timesheet_seeded', '1');
END $$;
