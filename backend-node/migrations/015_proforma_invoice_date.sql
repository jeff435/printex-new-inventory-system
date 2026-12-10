-- Printex — a pickable invoice date on proforma invoices.
--
-- Until now an invoice's date was simply the moment it was created. Staff
-- sometimes raise a quote after the fact (or ahead of time) and want the
-- invoice to carry the real date, so this adds an optional DATE the form
-- can set from a calendar. NULL means "use the creation date", which is how
-- every existing invoice keeps behaving.
--
-- Idempotent: guarded by IF NOT EXISTS.

ALTER TABLE proforma_invoices
    ADD COLUMN IF NOT EXISTS invoice_date DATE;
