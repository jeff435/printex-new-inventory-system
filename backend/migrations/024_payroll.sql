-- Payroll: who is paid, and one line per person per month with the figures of
-- the business's own pay sheet. Money is stored in KSh cents. Nothing here
-- calculates tax or statutory amounts - they are entered figures.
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

-- The pay sheet the business supplied, loaded once. The marker row stops a
-- restart from bringing back anyone who has since been removed or changed.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM app_settings WHERE key = 'payroll_seeded') THEN
        RETURN;
    END IF;

    WITH sheet (ord, name, phone, et, ot, wages, housing, nssf, shif, advance, savings, paye, note) AS (
        VALUES
        (1,  'Paul Wambua',       '0726003422', 12650, 8250, 57750, 495,  1980, 907.50, 26000, 3000,  1404.38, NULL),
        (2,  'Jackson Musyoka',   '0717125392', 0,     0,    60000, 450,  1800, 825,    11400, 3000,  731.25,  NULL),
        (3,  'Wycliffe Muendo',   '0746755536', 0,     0,    41800, 330,  1320, 605,    13000, 2000,  0,       NULL),
        (4,  'Maureen Mukami',    '0745206481', 13504, 6474, 31500, 225,  900,  412.50, 10000, 2000,  0,       NULL),
        (5,  'Simon Njiru',       '0723365470', 0,     0,    42000, 0,    0,    0,      10000, 5000,  0,       NULL),
        (6,  'Brian Imboto',      '0726121409', 6460,  9150, 55650, 450,  1800, 825,    11000, 3000,  731.25,  NULL),
        (7,  'Josephine Musyoki', '0719886846', 9003,  6038, 29400, 225,  900,  412.50, 10000, 2000,  0,       NULL),
        (8,  'Telvin Gitonga',    '0797346225', 0,     0,    26000, 0,    0,    0,      5000,  2000,  0,       NULL),
        (9,  'Nevis Fundi',       '0797626382', 0,     0,    0,     0,    0,    0,      0,     2000,  0,       NULL),
        (10, 'Juliet Wambeti',    '0711483132', 0,     0,    0,     0,    0,    0,      0,     2000,  0,       NULL),
        (11, 'James Gakinya',     '0713088145', 0,     0,    0,     540,  2160, 990,    0,     15000, 2077.50,
             'PAYE showed as ##### on the pay sheet. 2,077.50 was worked out from the other figures - please confirm.')
    ), people AS (
        INSERT INTO payroll_employees (name, phone, sort_order)
        SELECT name, phone, ord FROM sheet
        RETURNING id, sort_order
    )
    INSERT INTO payroll_entries
        (employee_id, period, et, ot, wages, housing_levy, nssf, shif, advance, savings, paye, note)
    SELECT p.id, '2026-11',
           (s.et * 100)::bigint, (s.ot * 100)::bigint, (s.wages * 100)::bigint,
           (s.housing * 100)::bigint, (s.nssf * 100)::bigint, (s.shif * 100)::bigint,
           (s.advance * 100)::bigint, (s.savings * 100)::bigint, (s.paye * 100)::bigint, s.note
    FROM sheet s JOIN people p ON p.sort_order = s.ord;

    INSERT INTO app_settings (key, value) VALUES ('payroll_seeded', '2026-11');
END $$;
