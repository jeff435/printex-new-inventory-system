-- Where a website order is going: county, town, area, landmark and (optionally) the map point
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS delivery_county VARCHAR(60);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS delivery_city VARCHAR(80);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS delivery_area VARCHAR(120);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS delivery_landmark VARCHAR(200);
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS delivery_lat DOUBLE PRECISION;
ALTER TABLE web_orders ADD COLUMN IF NOT EXISTS delivery_lng DOUBLE PRECISION;
