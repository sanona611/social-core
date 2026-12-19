BEGIN;

CREATE TABLE IF NOT EXISTS social_game_achievement_definitions (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  achievement_code varchar(64) NOT NULL CHECK (achievement_code ~ '^[a-z][a-z0-9._-]{0,63}$'),
  description varchar(160) NOT NULL CHECK (length(description) BETWEEN 1 AND 160),
  progression_track_code varchar(64),
  minimum_total_xp numeric(38,0),
  reward_code varchar(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,achievement_code),
  CHECK ((progression_track_code IS NULL) = (minimum_total_xp IS NULL)),
  CHECK (minimum_total_xp IS NULL OR minimum_total_xp >= 0),
  FOREIGN KEY (app_id,progression_track_code)
    REFERENCES social_game_progression_tracks(app_id,track_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,reward_code)
    REFERENCES social_game_reward_definitions(app_id,reward_code) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS social_game_achievement_unlocks (
  app_id varchar(128) NOT NULL,
  unlock_id uuid NOT NULL,
  achievement_code varchar(64) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  idempotency_key varchar(128) NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata)='object' AND octet_length(metadata::text)<=3000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,unlock_id),
  UNIQUE (app_id,achievement_code,app_user_id),
  UNIQUE (app_id,idempotency_key),
  FOREIGN KEY (app_id,achievement_code)
    REFERENCES social_game_achievement_definitions(app_id,achievement_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS social_game_achievement_unlocks_player_history_idx
  ON social_game_achievement_unlocks(app_id,app_user_id,created_at DESC,unlock_id DESC);

CREATE OR REPLACE FUNCTION social_reject_game_achievement_definition_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'game achievement definitions are immutable';
END;
$$;
DROP TRIGGER IF EXISTS social_game_achievement_definition_immutable ON social_game_achievement_definitions;
CREATE TRIGGER social_game_achievement_definition_immutable
  BEFORE UPDATE OR DELETE ON social_game_achievement_definitions
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_achievement_definition_mutation();

CREATE OR REPLACE FUNCTION social_reject_game_achievement_unlock_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'game achievement unlocks are append-only';
END;
$$;
DROP TRIGGER IF EXISTS social_game_achievement_unlock_immutable ON social_game_achievement_unlocks;
CREATE TRIGGER social_game_achievement_unlock_immutable
  BEFORE UPDATE OR DELETE ON social_game_achievement_unlocks
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_achievement_unlock_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['social_game_achievement_definitions','social_game_achievement_unlocks']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',
      t||'_tenant_select',t
    );
  END LOOP;
END $$;

CREATE POLICY social_game_achievement_definition_insert
  ON social_game_achievement_definitions FOR INSERT
  WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_achievement_unlock_insert
  ON social_game_achievement_unlocks FOR INSERT
  WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON social_game_achievement_definitions,social_game_achievement_unlocks FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT,INSERT ON social_game_achievement_definitions TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_achievement_unlocks TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
