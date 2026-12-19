-- Printex - website order workflow (received -> order created -> packaging -> sent by bike -> received)
-- and the promotions shown on the public Sales website.
-- Idempotent: safe to re-run on every start.

-- pickup | bike
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS delivery_method VARCHAR(10) NOT NULL DEFAULT 'pickup';
-- who tapped "Create order" (shown to the other staff and to the customer's tracker)
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS claimed_by    VARCHAR(120);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS rider_name    VARCHAR(120);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS rider_phone   VARCHAR(30);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS rider_note    VARCHAR(500);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS delivered_at  TIMESTAMPTZ;

-- Statuses: new | created | packaging | dispatched | delivered | cancelled
-- (older rows may still say contacted | quoted | closed; they are treated as created / created / delivered)

CREATE TABLE IF NOT EXISTS promos (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title       VARCHAR(120) NOT NULL,
    blurb       VARCHAR(300),
    badge       VARCHAR(40),                         -- e.g. "20% off", "This week"
    part_slugs  JSONB NOT NULL DEFAULT '[]'::jsonb,  -- parts on offer, by slug
    starts_at   TIMESTAMPTZ,
    ends_at     TIMESTAMPTZ,
    is_active   BOOLEAN NOT NULL DEFAULT true,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_promos_active ON promos (is_active, sort_order);
