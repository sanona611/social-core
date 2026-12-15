BEGIN;

CREATE TABLE IF NOT EXISTS social_rate_limit_buckets (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  policy_key varchar(128) NOT NULL,
  subject_hash char(64) NOT NULL CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  tokens double precision NOT NULL CHECK (tokens >= 0),
  capacity double precision NOT NULL CHECK (capacity > 0),
  refill_per_second double precision NOT NULL CHECK (refill_per_second > 0),
  updated_at timestamptz NOT NULL,
  last_allowed boolean NOT NULL DEFAULT true,
  PRIMARY KEY (app_id, policy_key, subject_hash),
  CHECK (tokens <= capacity)
);

CREATE INDEX IF NOT EXISTS social_rate_limit_buckets_updated_idx
  ON social_rate_limit_buckets (updated_at);

ALTER TABLE social_rate_limit_buckets ENABLE ROW LEVEL SECURITY;

COMMIT;
