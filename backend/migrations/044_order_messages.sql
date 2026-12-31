-- A log of every email and WhatsApp message sent about a website order, so each step is sent once and staff can see what the customer was told.
CREATE TABLE IF NOT EXISTS order_messages (
    id BIGSERIAL PRIMARY KEY,
    order_id uuid NOT NULL,
    kind VARCHAR(20) NOT NULL,
    channel VARCHAR(12) NOT NULL,
    to_addr VARCHAR(200),
    ok BOOLEAN NOT NULL DEFAULT true,
    by_name VARCHAR(120),
    auto BOOLEAN NOT NULL DEFAULT false,
    at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_messages_order_idx ON order_messages (order_id, at DESC);
