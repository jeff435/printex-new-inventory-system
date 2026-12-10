-- What each part does in the press (shown on the part card and drawer).
ALTER TABLE products ADD COLUMN IF NOT EXISTS functionality TEXT;
