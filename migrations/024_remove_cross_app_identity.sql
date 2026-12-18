BEGIN;

-- Remove tenant policies that still reference the legacy cross-app identity.
DROP POLICY IF EXISTS social_accounts_tenant_insert ON social_app_accounts;
DROP POLICY IF EXISTS social_accounts_tenant_update ON social_app_accounts;

-- Remove schema dependencies before dropping the legacy identity column.
ALTER TABLE social_app_accounts
  DROP CONSTRAINT IF EXISTS social_app_accounts_global_user_id_fkey;

DROP INDEX IF EXISTS social_app_accounts_global_idx;

ALTER TABLE social_app_accounts
  DROP COLUMN IF EXISTS global_user_id;

-- Account ownership is app-scoped; runtime roles may only mutate their app's
-- local accounts. No cross-app identity field remains in the authorization path.
CREATE POLICY social_accounts_tenant_insert ON social_app_accounts
  FOR INSERT WITH CHECK (app_id = social_current_app_id());

CREATE POLICY social_accounts_tenant_update ON social_app_accounts
  FOR UPDATE
  USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

-- Remove the obsolete cross-app identity and consent model.
DROP TABLE IF EXISTS social_consent_audit;
DROP TABLE IF EXISTS social_consents;
DROP TABLE IF EXISTS social_identity_link_audit;
DROP TABLE IF EXISTS social_global_identities;

COMMIT;
