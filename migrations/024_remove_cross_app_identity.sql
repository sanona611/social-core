BEGIN;

-- Accounts and all social data are owned by one application. Remove the
-- legacy cross-application identity and consent model without rewriting
-- already-applied migrations.
ALTER TABLE social_app_accounts
  DROP COLUMN IF EXISTS global_user_id;

DROP TABLE IF EXISTS social_consent_audit;
DROP TABLE IF EXISTS social_consents;
DROP TABLE IF EXISTS social_identity_link_audit;
DROP TABLE IF EXISTS social_global_identities;

COMMIT;
