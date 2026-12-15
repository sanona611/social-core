BEGIN;
ALTER TABLE social_moderation_actions ADD CONSTRAINT social_moderation_actions_app_action_unique UNIQUE(app_id,action_id);
CREATE TABLE social_moderation_appeals (
  appeal_id varchar(128) PRIMARY KEY,
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  action_id varchar(128) NOT NULL,
  appellant_id varchar(128) NOT NULL,
  statement varchar(2000) NOT NULL CHECK(length(btrim(statement)) >= 10),
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','upheld','overturned','withdrawn')),
  reviewer_id varchar(128),
  decision_note varchar(1000),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  decided_at timestamptz,
  FOREIGN KEY(app_id,action_id) REFERENCES social_moderation_actions(app_id,action_id) ON DELETE RESTRICT,
  FOREIGN KEY(app_id,appellant_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT,
  FOREIGN KEY(app_id,reviewer_id) REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT,
  UNIQUE(app_id,action_id,appellant_id)
);
CREATE INDEX social_moderation_appeals_queue_idx ON social_moderation_appeals(app_id,status,created_at,appeal_id);
CREATE INDEX social_moderation_appeals_user_idx ON social_moderation_appeals(app_id,appellant_id,created_at DESC);
ALTER TABLE social_moderation_appeals ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_moderation_appeals_tenant_select ON social_moderation_appeals FOR SELECT USING(app_id=social_current_app_id());
GRANT SELECT ON social_moderation_appeals TO PUBLIC;
COMMIT;
