-- Printex — reconcile enum labels for purchases / expenses
--
-- WHY THIS FILE EXISTS
-- `purchasestatus` and `expensecategory` can exist in two spellings depending
-- on how the database was first built:
--   * Base.metadata.create_all() (dev) wrote UPPERCASE labels  ('RECEIVED')
--   * 006_purchases_suppliers_expenses.sql writes lowercase    ('received')
-- The Purchase model sends lowercase (values_callable) while Expense sends the
-- member NAME (uppercase). On a dev-built database every query that touched
-- `purchases.status` therefore died with
--     invalid input value for enum purchasestatus: "received"
-- which took down /analytics/summary (every director/admin statistics card) and
-- /suppliers/analytics/spend-summary.
--
-- Making both spellings valid labels fixes every combination without touching
-- any row. Each statement is guarded, and — like 003_staff_roles.sql — this file
-- is not wrapped in a transaction (apply_sql_migrations runs it AUTOCOMMIT).

ALTER TYPE purchasestatus ADD VALUE IF NOT EXISTS 'draft';
ALTER TYPE purchasestatus ADD VALUE IF NOT EXISTS 'received';
ALTER TYPE purchasestatus ADD VALUE IF NOT EXISTS 'cancelled';
ALTER TYPE purchasestatus ADD VALUE IF NOT EXISTS 'DRAFT';
ALTER TYPE purchasestatus ADD VALUE IF NOT EXISTS 'RECEIVED';
ALTER TYPE purchasestatus ADD VALUE IF NOT EXISTS 'CANCELLED';

ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'RENT';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'UTILITIES';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'TRANSPORT';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'SALARIES';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'OFFICE_SUPPLIES';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'MAINTENANCE';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'OTHER';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'rent';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'utilities';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'transport';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'salaries';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'office_supplies';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'maintenance';
ALTER TYPE expensecategory ADD VALUE IF NOT EXISTS 'other';
