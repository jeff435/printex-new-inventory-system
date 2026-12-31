-- Services Printex offers (installation, repairs, servicing) shown on the public Sales website, and promos that can feature them
CREATE TABLE IF NOT EXISTS services (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug        VARCHAR(140) NOT NULL,
    title       VARCHAR(140) NOT NULL,
    machine     VARCHAR(100),
    summary     VARCHAR(300),
    description TEXT,
    image_url   VARCHAR(500),
    is_active   BOOLEAN NOT NULL DEFAULT true,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_services_slug ON services (slug);
CREATE INDEX IF NOT EXISTS ix_services_active ON services (is_active, sort_order);
ALTER TABLE promos ADD COLUMN IF NOT EXISTS service_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
