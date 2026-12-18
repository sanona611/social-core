BEGIN;

-- One bounded JSONB save document per app-local player.
CREATE TABLE IF NOT EXISTS social_player_game_data (
  app_id varchar(128) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, app_user_id),
  CONSTRAINT social_player_game_data_object_check CHECK (jsonb_typeof(data) = 'object'),
  CONSTRAINT social_player_game_data_size_check CHECK (octet_length(data::text) <= 16384),
  CONSTRAINT social_player_game_data_account_fk
    FOREIGN KEY (app_id, app_user_id)
    REFERENCES social_app_accounts(app_id, app_user_id) ON DELETE CASCADE
);

ALTER TABLE social_player_game_data ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_player_game_data FORCE ROW LEVEL SECURITY;

CREATE POLICY social_player_game_data_tenant_select ON social_player_game_data
  FOR SELECT USING (app_id = social_current_app_id());
CREATE POLICY social_player_game_data_tenant_insert ON social_player_game_data
  FOR INSERT WITH CHECK (app_id = social_current_app_id());
CREATE POLICY social_player_game_data_tenant_update ON social_player_game_data
  FOR UPDATE USING (app_id = social_current_app_id())
  WITH CHECK (app_id = social_current_app_id());

-- Existing mapped tenant roles receive only the operations required by the
-- player-facing API. Newly provisioned runtime roles must receive the same
-- table grants as part of the host's role-provisioning procedure.
DO $$
DECLARE
  target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target.role_name) THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON social_player_game_data TO %I', target.role_name);
    END IF;
  END LOOP;
END
$$;

COMMIT;
