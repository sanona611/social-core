BEGIN;

CREATE TABLE IF NOT EXISTS social_credential_nonces (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  digest char(64) NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  consumed_at timestamptz,
  PRIMARY KEY (app_id, digest),
  CHECK (expires_at > created_at),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);

CREATE INDEX IF NOT EXISTS social_credential_nonces_expiry_idx
  ON social_credential_nonces (expires_at)
  WHERE consumed_at IS NULL;

-- This table is accessed only through the trusted SocialCore persistence connection.
ALTER TABLE social_credential_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_credential_nonces FORCE ROW LEVEL SECURITY;

COMMIT;
