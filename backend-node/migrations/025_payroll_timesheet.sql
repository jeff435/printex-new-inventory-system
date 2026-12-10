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
