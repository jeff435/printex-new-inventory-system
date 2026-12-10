-- Payroll: who is paid, and one line per person per month.
-- Money is stored in KSh cents.
CREATE TABLE IF NOT EXISTS payroll_employees (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        VARCHAR(120) NOT NULL,
    phone       VARCHAR(30),
    status      VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_leave', 'left')),
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payroll_entries (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id   UUID NOT NULL REFERENCES payroll_employees(id) ON DELETE CASCADE,
    period        CHAR(7) NOT NULL,                       -- 'YYYY-MM'
    et            BIGINT NOT NULL DEFAULT 0,
    ot            BIGINT NOT NULL DEFAULT 0,
    wages         BIGINT NOT NULL DEFAULT 0,
    housing_levy  BIGINT NOT NULL DEFAULT 0,
    nssf          BIGINT NOT NULL DEFAULT 0,
    shif          BIGINT NOT NULL DEFAULT 0,
    advance       BIGINT NOT NULL DEFAULT 0,
    savings       BIGINT NOT NULL DEFAULT 0,
    paye          BIGINT NOT NULL DEFAULT 0,
    paid_on       DATE,
    note          VARCHAR(300),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (employee_id, period)
);

CREATE INDEX IF NOT EXISTS ix_payroll_entries_period ON payroll_entries (period);

-- The staff list, loaded once (names and phone numbers only - no pay figures).
-- The marker row stops a restart from bringing back anyone since removed.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM app_settings WHERE key = 'payroll_seeded') THEN
        RETURN;
    END IF;

    INSERT INTO payroll_employees (name, phone, sort_order) VALUES
        ('Paul Wambua', '0726003422', 1),
        ('Jackson Musyoka', '0717125392', 2),
        ('Wycliffe Muendo', '0746755536', 3),
        ('Maureen Mukami', '0745206481', 4),
        ('Simon Njiru', '0723365470', 5),
        ('Brian Imboto', '0726121409', 6),
        ('Josephine Musyoki', '0719886846', 7),
        ('Telvin Gitonga', '0797346225', 8),
        ('Nevis Fundi', '0797626382', 9),
        ('Juliet Wambeti', '0711483132', 10),
        ('James Gakinya', '0713088145', 11);

    INSERT INTO app_settings (key, value) VALUES ('payroll_seeded', '1');
END $$;
