-- Printex - who has been into the riders' page, and from what: a phone, a tablet or a computer.
-- One line each time a rider creates an account, signs in, opens the page again after a while, or gets the PIN wrong.
-- The riders table also remembers the device each rider used last. Idempotent: safe to re-run on every start.
ALTER TABLE riders ADD COLUMN IF NOT EXISTS last_device     VARCHAR(20);
ALTER TABLE riders ADD COLUMN IF NOT EXISTS last_platform   VARCHAR(30);
ALTER TABLE riders ADD COLUMN IF NOT EXISTS last_browser    VARCHAR(40);
ALTER TABLE riders ADD COLUMN IF NOT EXISTS last_signin_at  TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS rider_access_log (
    id           BIGSERIAL PRIMARY KEY,
    rider_id     UUID,
    rider_name   TEXT,
    rider_phone  TEXT,
    event        VARCHAR(20) NOT NULL,
    device       VARCHAR(20),
    platform     VARCHAR(30),
    browser      VARCHAR(40),
    in_app       BOOLEAN NOT NULL DEFAULT FALSE,
    at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_rider_access_log_at ON rider_access_log (at DESC);
