-- What visitors do on the public Sales website: page views, part views, searches (and how many results
-- each had), scans and basket adds. No names, phone numbers or IP addresses are stored.
CREATE TABLE IF NOT EXISTS site_events (
    id          BIGSERIAL PRIMARY KEY,
    kind        TEXT NOT NULL,
    path        TEXT,
    term        TEXT,
    slug        TEXT,
    results     INTEGER,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_site_events_created ON site_events (created_at);
CREATE INDEX IF NOT EXISTS ix_site_events_kind_created ON site_events (kind, created_at);
-- The riders who deliver website orders: pick one from the list instead of typing a name each time.
CREATE TABLE IF NOT EXISTS riders (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        TEXT NOT NULL,
    phone       TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);