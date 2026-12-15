BEGIN;
CREATE TABLE IF NOT EXISTS social_apps (
 app_id varchar(128) PRIMARY KEY, slug varchar(63) NOT NULL UNIQUE,
 display_name varchar(100) NOT NULL, status varchar(16) NOT NULL CHECK(status IN ('active','suspended')),
 created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS social_global_identities (
 global_user_id varchar(128) PRIMARY KEY, created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS social_app_accounts (
 app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE RESTRICT,
 app_user_id varchar(128) NOT NULL,
 global_user_id varchar(128) REFERENCES social_global_identities(global_user_id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(app_id,app_user_id)
);
CREATE INDEX IF NOT EXISTS social_app_accounts_global_idx ON social_app_accounts(global_user_id) WHERE global_user_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS social_identity_link_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 global_user_id varchar(128) NOT NULL REFERENCES social_global_identities(global_user_id) ON DELETE RESTRICT,
 accounts jsonb NOT NULL CHECK(jsonb_typeof(accounts)='array' AND jsonb_array_length(accounts)=2),
 occurred_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS social_consents (
 id varchar(128) PRIMARY KEY,
 global_user_id varchar(128) NOT NULL REFERENCES social_global_identities(global_user_id) ON DELETE RESTRICT,
 source_app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE RESTRICT,
 target_app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE RESTRICT,
 permission varchar(64) NOT NULL CHECK(permission IN ('profile.display_name','profile.avatar','profile.username','profile.friends','presence.online','game.statistics')),
 granted_at timestamptz NOT NULL, revoked_at timestamptz, policy_version varchar(128) NOT NULL,
 CHECK(source_app_id <> target_app_id), CHECK(revoked_at IS NULL OR revoked_at >= granted_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS social_consents_one_active_scope ON social_consents(global_user_id,source_app_id,target_app_id,permission) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS social_consent_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 event_type varchar(32) NOT NULL CHECK(event_type IN ('consent.granted','consent.revoked')),
 consent_id varchar(128) NOT NULL, global_user_id varchar(128) NOT NULL,
 source_app_id varchar(128) NOT NULL, target_app_id varchar(128) NOT NULL,
 permission varchar(64) NOT NULL, policy_version varchar(128) NOT NULL, occurred_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS social_audit_chain_heads (
 app_id varchar(128) PRIMARY KEY REFERENCES social_apps(app_id) ON DELETE RESTRICT,
 sequence bigint NOT NULL CHECK(sequence>0), last_hash char(64) NOT NULL CHECK(last_hash ~ '^[0-9a-f]{64}$')
);
CREATE TABLE IF NOT EXISTS social_audit_events (
 id varchar(128) PRIMARY KEY, app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE RESTRICT,
 sequence bigint NOT NULL CHECK(sequence>0), actor_type varchar(16) NOT NULL CHECK(actor_type IN ('user','admin','service','system')),
 actor_id varchar(256) NOT NULL, action varchar(128) NOT NULL, resource_type varchar(128) NOT NULL,
 resource_id varchar(256), outcome varchar(16) NOT NULL CHECK(outcome IN ('success','denied','failure')),
 reason_code varchar(128), correlation_id varchar(128) NOT NULL,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(metadata)='object'),
 occurred_at timestamptz NOT NULL, previous_hash char(64) NOT NULL CHECK(previous_hash ~ '^[0-9a-f]{64}$'),
 event_hash char(64) NOT NULL CHECK(event_hash ~ '^[0-9a-f]{64}$'), UNIQUE(app_id,sequence)
);
CREATE INDEX IF NOT EXISTS social_audit_events_app_time_idx ON social_audit_events(app_id,occurred_at DESC);
CREATE OR REPLACE FUNCTION social_reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit records are append-only'; END; $$;
DROP TRIGGER IF EXISTS social_audit_events_immutable ON social_audit_events;
CREATE TRIGGER social_audit_events_immutable BEFORE UPDATE OR DELETE ON social_audit_events FOR EACH ROW EXECUTE FUNCTION social_reject_audit_mutation();
DROP TRIGGER IF EXISTS social_identity_link_audit_immutable ON social_identity_link_audit;
CREATE TRIGGER social_identity_link_audit_immutable BEFORE UPDATE OR DELETE ON social_identity_link_audit FOR EACH ROW EXECUTE FUNCTION social_reject_audit_mutation();
DROP TRIGGER IF EXISTS social_consent_audit_immutable ON social_consent_audit;
CREATE TRIGGER social_consent_audit_immutable BEFORE UPDATE OR DELETE ON social_consent_audit FOR EACH ROW EXECUTE FUNCTION social_reject_audit_mutation();
DROP TRIGGER IF EXISTS social_audit_heads_immutable ON social_audit_chain_heads;
CREATE TRIGGER social_audit_heads_immutable BEFORE DELETE ON social_audit_chain_heads FOR EACH ROW EXECUTE FUNCTION social_reject_audit_mutation();
COMMIT;
