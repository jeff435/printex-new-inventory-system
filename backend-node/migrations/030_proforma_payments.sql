-- Printex - part payments (deposits) on proforma invoices, so the Debts page can
-- show what each company still owes and when each payment was received.
-- Money is stored in KSh cents, like the rest of the proforma tables.
-- Idempotent: safe to re-run on every start.
CREATE TABLE IF NOT EXISTS proforma_payments (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    proforma_invoice_id UUID NOT NULL REFERENCES proforma_invoices(id) ON DELETE CASCADE,
    amount_kes          INTEGER NOT NULL CHECK (amount_kes > 0),
    paid_on             DATE NOT NULL,
    method              VARCHAR(30),
    reference           VARCHAR(100),
    note                VARCHAR(300),
    -- true for the payment that was created by pressing "Mark as paid" (the
    -- remaining balance); it is removed again if the invoice is un-paid.
    closes_invoice      BOOLEAN NOT NULL DEFAULT false,
    recorded_by_id      UUID REFERENCES users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The Python API's model carries created_at AND updated_at on every table; keep
-- both backends on the same shape (also fixes a table made before this column).
ALTER TABLE proforma_payments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS ix_proforma_payments_invoice ON proforma_payments (proforma_invoice_id);
CREATE INDEX IF NOT EXISTS ix_proforma_payments_paid_on ON proforma_payments (paid_on);
