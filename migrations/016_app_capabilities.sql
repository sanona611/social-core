BEGIN;

CREATE TABLE IF NOT EXISTS social_app_capabilities (
  app_id varchar(128) PRIMARY KEY REFERENCES social_apps(app_id) ON DELETE CASCADE,
  capabilities jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT social_app_capabilities_object_check CHECK (jsonb_typeof(capabilities) = 'object')
);

ALTER TABLE social_app_capabilities ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_app_capabilities_tenant_select ON social_app_capabilities
  FOR SELECT USING (app_id = social_current_app_id());
-- No tenant write policy: only the trusted persistence role may change capabilities.

COMMIT;
