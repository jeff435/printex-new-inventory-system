-- Printex - rider accounts. One QR code for every rider: a rider scans it, creates an account (name, phone
-- and a 4-digit PIN) and from then on sees the deliveries the office assigns to their phone number.
-- The account lives on the existing riders table, so a rider the office already saved is claimed, not duplicated.
-- Idempotent: safe to re-run on every start.
ALTER TABLE riders ADD COLUMN IF NOT EXISTS phone_key      VARCHAR(12);
ALTER TABLE riders ADD COLUMN IF NOT EXISTS key_hash       VARCHAR(64);
ALTER TABLE riders ADD COLUMN IF NOT EXISTS pin_hash       VARCHAR(128);
ALTER TABLE riders ADD COLUMN IF NOT EXISTS registered_at  TIMESTAMPTZ;
ALTER TABLE riders ADD COLUMN IF NOT EXISTS pin_fails      INTEGER NOT NULL DEFAULT 0;
ALTER TABLE riders ADD COLUMN IF NOT EXISTS locked_until   TIMESTAMPTZ;
ALTER TABLE riders ADD COLUMN IF NOT EXISTS last_lat       DOUBLE PRECISION;
ALTER TABLE riders ADD COLUMN IF NOT EXISTS last_lng       DOUBLE PRECISION;
ALTER TABLE riders ADD COLUMN IF NOT EXISTS last_accuracy  REAL;
ALTER TABLE riders ADD COLUMN IF NOT EXISTS seen_at        TIMESTAMPTZ;

-- One account per phone number (the last nine digits, so 0712 345 678 and +254 712 345 678 are the same rider).
CREATE UNIQUE INDEX IF NOT EXISTS ux_riders_phone_key ON riders (phone_key) WHERE registered_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_riders_key_hash ON riders (key_hash) WHERE key_hash IS NOT NULL;
