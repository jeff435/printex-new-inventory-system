-- Website shop accounts (separate from staff users and from the business customers table), their sign-in sessions, and what the rider collected
CREATE TABLE IF NOT EXISTS shop_accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(200) NOT NULL,
    name VARCHAR(120) NOT NULL,
    phone VARCHAR(30),
    pw_hash VARCHAR(200),
    google_sub VARCHAR(80),
    pw_fails INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_shop_accounts_email ON shop_accounts (lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS ux_shop_accounts_google ON shop_accounts (google_sub) WHERE google_sub IS NOT NULL;
CREATE TABLE IF NOT EXISTS shop_account_sessions (
    key_hash VARCHAR(64) PRIMARY KEY,
    customer_id uuid NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_shop_account_sessions_account ON shop_account_sessions (customer_id);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS account_id uuid;
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS paid_amount BIGINT;
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS paid_method VARCHAR(20);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS paid_note VARCHAR(300);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
