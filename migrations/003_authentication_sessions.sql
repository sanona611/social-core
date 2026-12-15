BEGIN;

CREATE TABLE IF NOT EXISTS social_sessions (
  session_id uuid PRIMARY KEY,
  app_id varchar(128) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  access_token_hash char(64) NOT NULL CHECK (access_token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  access_expires_at timestamptz NOT NULL CHECK (access_expires_at > created_at),
  revoked_at timestamptz,
  FOREIGN KEY (app_id, app_user_id)
    REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS social_sessions_account_idx
  ON social_sessions(app_id, app_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS social_sessions_active_idx
  ON social_sessions(app_id, created_at DESC) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS social_refresh_tokens (
  token_id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES social_sessions(session_id) ON DELETE RESTRICT,
  family_id uuid NOT NULL,
  token_hash char(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at),
  consumed_at timestamptz,
  replaced_by_token_id uuid REFERENCES social_refresh_tokens(token_id) ON DELETE RESTRICT,
  revoked_at timestamptz,
  CHECK (consumed_at IS NULL OR consumed_at >= issued_at)
);
CREATE INDEX IF NOT EXISTS social_refresh_tokens_family_idx
  ON social_refresh_tokens(family_id);
CREATE INDEX IF NOT EXISTS social_refresh_tokens_session_idx
  ON social_refresh_tokens(session_id);

ALTER TABLE social_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_sessions_tenant_select ON social_sessions
  FOR SELECT USING (app_id = social_current_app_id());

ALTER TABLE social_refresh_tokens ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_refresh_tokens_tenant_select ON social_refresh_tokens
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM social_sessions s
      WHERE s.session_id = social_refresh_tokens.session_id
        AND s.app_id = social_current_app_id()
    )
  );

COMMIT;
