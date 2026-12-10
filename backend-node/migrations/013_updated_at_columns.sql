-- Printex — every ORM model inherits created_at + updated_at from app.database.Base,
-- but two tables created by hand-written migrations never got updated_at.
--
-- Effect of the gap: ANY query that loaded product_suppliers failed with
--   UndefinedColumnError: column product_suppliers.updated_at does not exist
-- and list/get product silently fell back to their "no suppliers" path, so
-- supplier tags never showed anywhere and the fallback hid the real problem.
-- admin_ai_memories had the same defect ("remember that…" would have failed).
--
-- Idempotent.

ALTER TABLE product_suppliers
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE admin_ai_memories
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
