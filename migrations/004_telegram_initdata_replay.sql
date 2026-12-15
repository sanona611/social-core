BEGIN;
CREATE TABLE IF NOT EXISTS social_telegram_initdata_replays (
  digest char(64) PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS social_telegram_initdata_replays_expiry_idx
  ON social_telegram_initdata_replays(expires_at);
COMMIT;
