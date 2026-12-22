-- A bonus for the month on each person's pay line. It is an amount typed in for
-- that month, added to the gross pay; it is not carried on to the next month.
ALTER TABLE payroll_entries ADD COLUMN IF NOT EXISTS bonus BIGINT NOT NULL DEFAULT 0;
