-- Printex — "paid" status and payment details on proforma invoices, plus
-- part / service line kinds.
--
-- 1. PAID replaces CONVERTED as the final status of a proforma. Marking an
--    invoice PAID is what takes its parts off the shelf. The payment details
--    (date, method, reference, who recorded it) live on the invoice itself.
--    (Rows still on CONVERTED are moved to PAID by 018, which has to be a
--    separate file because Postgres will not use a new enum label in the
--    same transaction that added it.)
-- 2. Each line is a PART or a SERVICE, so an invoice can quote parts only,
--    services only, or both (printed as separate quotations).
--
-- Idempotent. The one-off backfill of existing lines only runs the first time
-- the `kind` column is added, so it can never overwrite later edits.

ALTER TYPE proformastatus ADD VALUE IF NOT EXISTS 'PAID';
ALTER TYPE proformastatus ADD VALUE IF NOT EXISTS 'CONVERTED';

ALTER TABLE proforma_invoices
    ADD COLUMN IF NOT EXISTS paid_on DATE,
    ADD COLUMN IF NOT EXISTS payment_method VARCHAR(30),
    ADD COLUMN IF NOT EXISTS payment_reference VARCHAR(100),
    ADD COLUMN IF NOT EXISTS paid_by_id UUID REFERENCES users(id);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'proforma_invoice_items' AND column_name = 'kind'
    ) THEN
        ALTER TABLE proforma_invoice_items
            ADD COLUMN kind VARCHAR(10) NOT NULL DEFAULT 'PART';

        -- Lines that are labour / repairs / servicing become SERVICE.
        UPDATE proforma_invoice_items
           SET kind = 'SERVICE'
         WHERE description ~* '(\(hrs\)|\mhrs?\M|repair|overtime|labour|servic|relocation|refilling|restore operations|mechanical works|electrical works|machine check)';
    END IF;
END $$;
