-- The shillings-per-dollar rate, used ONLY to show what a USD buying price comes
-- to in KSh. Stored prices stay in their own currency and are never rewritten
-- with it. A director or the administrator changes it on screen, so the insert
-- must not overwrite their figure on the next start.
-- Starting figure: Central Bank of Kenya indicative rate of 4 December 2026.
CREATE TABLE IF NOT EXISTS app_settings (
    key        VARCHAR(50) PRIMARY KEY,
    value      VARCHAR(100) NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO app_settings (key, value) VALUES ('usd_to_kes_rate', '130.20')
ON CONFLICT (key) DO NOTHING;
