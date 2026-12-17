-- Printex - money a company has paid by cheque (or any way) when nobody knows yet
-- which invoice it is for. All that is known is whether it was for parts or services.
-- The Debts page counts it as paid by that company and takes it off what they owe,
-- oldest invoice first, without touching any invoice or any stock.
-- Money is stored in KSh cents. Idempotent: safe to re-run on every start.
CREATE TABLE IF NOT EXISTS company_payments (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_key   VARCHAR(200) NOT NULL,
    customer_name  VARCHAR(200) NOT NULL,
    amount_kes     BIGINT NOT NULL CHECK (amount_kes > 0),
    paid_on        DATE NOT NULL,
    method         VARCHAR(30) NOT NULL DEFAULT 'CHEQUE',
    -- PARTS | SERVICES | UNKNOWN (the customer did not say)
    applies_to     VARCHAR(20) NOT NULL DEFAULT 'UNKNOWN',
    reference      VARCHAR(100),
    note           VARCHAR(300),
    recorded_by_id UUID REFERENCES users(id),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_company_payments_key ON company_payments (customer_key);
CREATE INDEX IF NOT EXISTS ix_company_payments_paid_on ON company_payments (paid_on);
