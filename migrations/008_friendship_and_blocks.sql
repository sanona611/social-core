BEGIN;

CREATE TABLE IF NOT EXISTS social_friendships (
  request_id varchar(128) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  requester_id varchar(128) NOT NULL,
  addressee_id varchar(128) NOT NULL,
  least_user_id varchar(128) GENERATED ALWAYS AS (LEAST(requester_id, addressee_id)) STORED,
  greatest_user_id varchar(128) GENERATED ALWAYS AS (GREATEST(requester_id, addressee_id)) STORED,
  status varchar(16) NOT NULL CHECK (status IN ('pending','accepted','rejected','cancelled','removed')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT social_friendships_distinct_accounts CHECK (requester_id <> addressee_id),
  CONSTRAINT social_friendships_requester_fk FOREIGN KEY (app_id,requester_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE,
  CONSTRAINT social_friendships_addressee_fk FOREIGN KEY (app_id,addressee_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE,
  CONSTRAINT social_friendships_pair_unique UNIQUE (app_id,least_user_id,greatest_user_id)
);

CREATE INDEX IF NOT EXISTS social_friendships_incoming_idx
  ON social_friendships(app_id,addressee_id,created_at DESC) WHERE status='pending';
CREATE INDEX IF NOT EXISTS social_friendships_outgoing_idx
  ON social_friendships(app_id,requester_id,created_at DESC) WHERE status='pending';
CREATE INDEX IF NOT EXISTS social_friendships_friends_idx
  ON social_friendships(app_id,requester_id,updated_at DESC) WHERE status='accepted';
CREATE INDEX IF NOT EXISTS social_friendships_friends_reverse_idx
  ON social_friendships(app_id,addressee_id,updated_at DESC) WHERE status='accepted';

CREATE TABLE IF NOT EXISTS social_user_blocks (
  app_id varchar(128) NOT NULL,
  blocker_id varchar(128) NOT NULL,
  blocked_id varchar(128) NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (app_id,blocker_id,blocked_id),
  CONSTRAINT social_user_blocks_distinct_accounts CHECK (blocker_id <> blocked_id),
  CONSTRAINT social_user_blocks_blocker_fk FOREIGN KEY (app_id,blocker_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE,
  CONSTRAINT social_user_blocks_blocked_fk FOREIGN KEY (app_id,blocked_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS social_user_blocks_reverse_idx ON social_user_blocks(app_id,blocked_id);

ALTER TABLE social_friendships ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_user_blocks ENABLE ROW LEVEL SECURITY;

CREATE POLICY social_friendships_tenant_select ON social_friendships
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_friendships_tenant_insert ON social_friendships
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_friendships_tenant_update ON social_friendships
  FOR UPDATE USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

CREATE POLICY social_user_blocks_tenant_select ON social_user_blocks
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_user_blocks_tenant_insert ON social_user_blocks
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_user_blocks_tenant_delete ON social_user_blocks
  FOR DELETE USING (app_id = social_current_app_id());

COMMIT;
