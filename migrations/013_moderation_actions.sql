BEGIN;
ALTER TABLE social_messages
  ADD COLUMN moderation_removed_at timestamptz,
  ADD COLUMN moderation_removed_by varchar(128),
  ADD COLUMN moderation_action_id varchar(128);
CREATE TABLE social_moderation_actions (
  action_id varchar(128) PRIMARY KEY,
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  actor_id varchar(128) NOT NULL, target_user_id varchar(128), message_id varchar(128),
  action_type varchar(32) NOT NULL CHECK(action_type IN ('warn','remove_message','restrict_messaging','suspend_account','ban_account')),
  reason_code varchar(32) NOT NULL, note varchar(500) NOT NULL DEFAULT '', created_at timestamptz NOT NULL,
  expires_at timestamptz, revoked_at timestamptz, revoked_by varchar(128), revoke_reason_code varchar(32),
  CHECK ((action_type='remove_message' AND message_id IS NOT NULL AND target_user_id IS NOT NULL)
      OR (action_type<>'remove_message' AND target_user_id IS NOT NULL AND message_id IS NULL)),
  CHECK ((action_type IN ('restrict_messaging','suspend_account') AND expires_at IS NOT NULL)
      OR (action_type NOT IN ('restrict_messaging','suspend_account') AND expires_at IS NULL)),
  FOREIGN KEY(app_id,actor_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT,
  FOREIGN KEY(app_id,target_user_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT
);
CREATE INDEX social_moderation_actions_target_idx ON social_moderation_actions(app_id,target_user_id,created_at DESC);
CREATE TABLE social_moderation_restrictions (
  restriction_id varchar(128) PRIMARY KEY, app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  target_user_id varchar(128) NOT NULL, action_id varchar(128) NOT NULL UNIQUE REFERENCES social_moderation_actions(action_id) ON DELETE RESTRICT,
  restriction_type varchar(16) NOT NULL CHECK(restriction_type IN ('messaging','account')),
  starts_at timestamptz NOT NULL, expires_at timestamptz, revoked_at timestamptz, expired_at timestamptz,
  FOREIGN KEY(app_id,target_user_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT,
  CHECK(expires_at IS NULL OR expires_at>starts_at)
);
CREATE INDEX social_moderation_restrictions_active_idx ON social_moderation_restrictions(app_id,target_user_id,restriction_type)
  WHERE revoked_at IS NULL AND expired_at IS NULL;
ALTER TABLE social_messages ADD CONSTRAINT social_messages_moderation_action_fk
  FOREIGN KEY(moderation_action_id) REFERENCES social_moderation_actions(action_id) ON DELETE RESTRICT;
CREATE OR REPLACE FUNCTION social_reject_moderation_action_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'moderation action history is append-only'; END IF;
  IF OLD.action_id<>NEW.action_id OR OLD.app_id<>NEW.app_id OR OLD.actor_id<>NEW.actor_id
     OR OLD.target_user_id IS DISTINCT FROM NEW.target_user_id OR OLD.message_id IS DISTINCT FROM NEW.message_id
     OR OLD.action_type<>NEW.action_type OR OLD.reason_code<>NEW.reason_code OR OLD.note<>NEW.note
     OR OLD.created_at<>NEW.created_at OR OLD.expires_at IS DISTINCT FROM NEW.expires_at
     OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_by IS NULL OR NEW.revoke_reason_code IS NULL THEN
    RAISE EXCEPTION 'moderation action history is immutable except one-way reversal';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER social_moderation_actions_immutable BEFORE UPDATE OR DELETE ON social_moderation_actions
  FOR EACH ROW EXECUTE FUNCTION social_reject_moderation_action_mutation();
ALTER TABLE social_moderation_actions ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_moderation_actions_tenant_select ON social_moderation_actions FOR SELECT USING(app_id=social_current_app_id());
GRANT SELECT ON social_moderation_actions TO PUBLIC;
ALTER TABLE social_moderation_restrictions ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_moderation_restrictions_tenant_select ON social_moderation_restrictions FOR SELECT USING(app_id=social_current_app_id());
GRANT SELECT ON social_moderation_restrictions TO PUBLIC;
COMMIT;
