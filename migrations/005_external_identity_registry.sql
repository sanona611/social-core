BEGIN;
CREATE TABLE IF NOT EXISTS social_external_identities (
  identity_id varchar(128) PRIMARY KEY,
  app_id varchar(128) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  provider varchar(64) NOT NULL CHECK (length(btrim(provider)) > 0),
  issuer varchar(512) NOT NULL CHECK (length(btrim(issuer)) > 0),
  subject varchar(1024) NOT NULL CHECK (length(btrim(subject)) > 0),
  verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (app_id, app_user_id) REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE RESTRICT,
  CONSTRAINT social_external_identities_provider_subject_unique UNIQUE (app_id, provider, issuer, subject)
);
CREATE INDEX IF NOT EXISTS social_external_identities_account_idx ON social_external_identities(app_id, app_user_id, created_at);
ALTER TABLE social_external_identities ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_external_identities_tenant_select ON social_external_identities FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_external_identities_tenant_insert ON social_external_identities FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_external_identities_tenant_delete ON social_external_identities FOR DELETE USING (app_id = social_current_app_id());
COMMIT;
