BEGIN;

-- Application login roles are mapped to exactly one app. The mapping is read
-- only through a SECURITY DEFINER function; tenant roles cannot edit it.
CREATE TABLE IF NOT EXISTS social_app_runtime_roles (
  role_name name PRIMARY KEY,
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION social_current_app_id()
RETURNS varchar(128)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT mapping.app_id
  FROM public.social_app_runtime_roles AS mapping
  WHERE mapping.role_name = session_user::name
$$;

REVOKE ALL ON FUNCTION social_current_app_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION social_current_app_id() TO PUBLIC;

-- Tenant tables: an unmapped role resolves to NULL and therefore sees no rows.
ALTER TABLE social_apps ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_apps_tenant_select ON social_apps
  FOR SELECT USING (app_id = social_current_app_id());

ALTER TABLE social_app_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_accounts_tenant_select ON social_app_accounts
  FOR SELECT USING (app_id = social_current_app_id());

-- Tenant applications may provision/update only unlinked local accounts.
-- Only the trusted SocialCore service may assign or change global_user_id.
CREATE POLICY social_accounts_tenant_insert ON social_app_accounts
  FOR INSERT WITH CHECK (
    app_id = social_current_app_id()
    AND global_user_id IS NULL
  );

CREATE POLICY social_accounts_tenant_update ON social_app_accounts
  FOR UPDATE
  USING (app_id = social_current_app_id() AND global_user_id IS NULL)
  WITH CHECK (app_id = social_current_app_id() AND global_user_id IS NULL);

ALTER TABLE social_consents ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_consents_tenant_select ON social_consents
  FOR SELECT USING (
    source_app_id = social_current_app_id()
    OR target_app_id = social_current_app_id()
  );

ALTER TABLE social_consent_audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_consent_audit_tenant_select ON social_consent_audit
  FOR SELECT USING (
    source_app_id = social_current_app_id()
    OR target_app_id = social_current_app_id()
  );

ALTER TABLE social_audit_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_audit_events_tenant_select ON social_audit_events
  FOR SELECT USING (app_id = social_current_app_id());

ALTER TABLE social_audit_chain_heads ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_audit_heads_tenant_select ON social_audit_chain_heads
  FOR SELECT USING (app_id = social_current_app_id());

-- Global identities and identity-link audit are deliberately not exposed to
-- tenant SQL roles. Cross-app linking and consent writes remain service-layer
-- operations and must use a separately controlled backend role.

COMMIT;
