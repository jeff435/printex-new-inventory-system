-- Website customer accounts (separate from staff users), their sign-in sessions, and what the rider collected
CREATE TABLE IF NOT EXISTS customers (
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
CREATE UNIQUE INDEX IF NOT EXISTS ux_customers_email ON customers (lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS ux_customers_google ON customers (google_sub) WHERE google_sub IS NOT NULL;
CREATE TABLE IF NOT EXISTS customer_sessions (
    key_hash VARCHAR(64) PRIMARY KEY,
    customer_id uuid NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_customer_sessions_customer ON customer_sessions (customer_id);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS customer_id uuid;
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS paid_amount BIGINT;
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS paid_method VARCHAR(20);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS paid_note VARCHAR(300);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
