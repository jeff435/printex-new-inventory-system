-- Printex - the rider portal. Each bike delivery gets a secret link (shown to staff as a QR code).
-- The rider opens it, gives a name and phone number, shares their location, and works the job from
-- their phone. The latest position is kept on the order, with a short trail for the map.
-- Idempotent: safe to re-run on every start.
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS rider_token       VARCHAR(64);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS rider_key_hash    VARCHAR(64);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS rider_joined_at   TIMESTAMPTZ;
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS rider_arrived_at  TIMESTAMPTZ;
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS rider_lat         DOUBLE PRECISION;
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS rider_lng         DOUBLE PRECISION;
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS rider_accuracy    REAL;
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS rider_seen_at     TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS ux_web_orders_rider_token ON web_orders (rider_token) WHERE rider_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS rider_locations (
    id          BIGSERIAL PRIMARY KEY,
    order_id    UUID NOT NULL REFERENCES web_orders(id) ON DELETE CASCADE,
    lat         DOUBLE PRECISION NOT NULL,
    lng         DOUBLE PRECISION NOT NULL,
    accuracy    REAL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_rider_locations_order ON rider_locations (order_id, recorded_at DESC);
