-- Stores only HMAC-derived client identifiers and rate-limit counters.
-- Chat messages, raw IP addresses, and Turnstile tokens are never stored.
CREATE TABLE IF NOT EXISTS client_limits (
  client_hash TEXT PRIMARY KEY,
  minute_window INTEGER NOT NULL,
  minute_count INTEGER NOT NULL DEFAULT 1 CHECK (minute_count >= 1),
  day_window INTEGER NOT NULL,
  day_count INTEGER NOT NULL DEFAULT 1 CHECK (day_count >= 1)
);

CREATE INDEX IF NOT EXISTS idx_client_limits_day_window
  ON client_limits(day_window);
