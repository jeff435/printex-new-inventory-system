-- Printex - orders placed by customers on the public Sales website.
-- No prices are held here: the website shows none, so each order is a request that
-- staff price and turn into a proforma invoice. Lines are a JSON snapshot of what the
-- customer asked for (part name + part number + quantity) so the order still reads
-- correctly if a part is later renamed or removed.
-- Idempotent: safe to re-run on every start.
CREATE TABLE IF NOT EXISTS web_orders (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reference      VARCHAR(24) NOT NULL UNIQUE,
    customer_name  VARCHAR(120) NOT NULL,
    phone          VARCHAR(30)  NOT NULL,
    email          VARCHAR(200),
    company        VARCHAR(160),
    delivery       VARCHAR(300),
    notes          VARCHAR(1000),
    items          JSONB NOT NULL DEFAULT '[]'::jsonb,
    -- new | contacted | quoted | closed | cancelled
    status         VARCHAR(20) NOT NULL DEFAULT 'new',
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_web_orders_created ON web_orders (created_at DESC);
CREATE INDEX IF NOT EXISTS ix_web_orders_status ON web_orders (status);
