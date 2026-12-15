BEGIN;

CREATE TABLE IF NOT EXISTS social_user_presence (
  app_id varchar(128) NOT NULL,
  user_id varchar(128) NOT NULL,
  last_seen_at timestamptz,
  visibility varchar(16) NOT NULL DEFAULT 'friends'
    CHECK (visibility IN ('everyone','friends','nobody')),
  show_last_seen boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,user_id),
  CONSTRAINT social_user_presence_account_fk
    FOREIGN KEY (app_id,user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS social_presence_leases (
  app_id varchar(128) NOT NULL,
  user_id varchar(128) NOT NULL,
  session_id varchar(128) NOT NULL,
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,user_id,session_id),
  CONSTRAINT social_presence_leases_expiry_check CHECK (expires_at > updated_at),
  CONSTRAINT social_presence_leases_account_fk
    FOREIGN KEY (app_id,user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS social_presence_leases_expiry_idx
  ON social_presence_leases(expires_at);
CREATE INDEX IF NOT EXISTS social_user_presence_app_seen_idx
  ON social_user_presence(app_id,last_seen_at DESC);

ALTER TABLE social_user_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_presence_leases ENABLE ROW LEVEL SECURITY;

CREATE POLICY social_user_presence_tenant_select ON social_user_presence
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_user_presence_tenant_insert ON social_user_presence
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_user_presence_tenant_update ON social_user_presence
  FOR UPDATE USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

CREATE POLICY social_presence_leases_tenant_select ON social_presence_leases
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_presence_leases_tenant_insert ON social_presence_leases
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_presence_leases_tenant_update ON social_presence_leases
  FOR UPDATE USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_presence_leases_tenant_delete ON social_presence_leases
  FOR DELETE USING (app_id = social_current_app_id());

COMMIT;
