-- Printex — the old CONVERTED status is now PAID (see 017). Any invoice still
-- on CONVERTED had been turned into a sale, i.e. completed, so it becomes PAID.
-- Does not touch stock: whatever was deducted for it stays deducted.
UPDATE proforma_invoices SET status = 'PAID' WHERE status::text IN ('CONVERTED', 'converted');
