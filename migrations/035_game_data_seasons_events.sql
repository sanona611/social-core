BEGIN;

CREATE TABLE IF NOT EXISTS social_game_seasons (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  season_code varchar(64) NOT NULL CHECK (season_code ~ '^[a-z][a-z0-9._-]{0,63}$'),
  title varchar(160) NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  timezone varchar(64) NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,season_code),
  CHECK (ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS social_game_season_events (
  app_id varchar(128) NOT NULL,
  event_id uuid NOT NULL,
  season_code varchar(64) NOT NULL,
  event_code varchar(64) NOT NULL CHECK (event_code ~ '^[a-z][a-z0-9._-]{0,63}$'),
  title varchar(160) NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,event_id),
  UNIQUE (app_id,season_code,event_code),
  UNIQUE (app_id,event_id,event_code,season_code),
  FOREIGN KEY (app_id,season_code)
    REFERENCES social_game_seasons(app_id,season_code) ON DELETE RESTRICT,
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS social_game_season_events_window_idx
  ON social_game_season_events(app_id,season_code,starts_at,ends_at);

CREATE TABLE IF NOT EXISTS social_game_event_player_scores (
  app_id varchar(128) NOT NULL,
  event_id uuid NOT NULL,
  event_code varchar(64) NOT NULL,
  season_code varchar(64) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  score numeric(38,0) NOT NULL CHECK (score >= 0),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (app_id,event_id,app_user_id),
  FOREIGN KEY (app_id,event_id,event_code,season_code)
    REFERENCES social_game_season_events(app_id,event_id,event_code,season_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS social_game_event_player_scores_leaderboard_idx
  ON social_game_event_player_scores(app_id,event_id,score DESC,app_user_id);

CREATE TABLE IF NOT EXISTS social_game_event_score_events (
  app_id varchar(128) NOT NULL,
  score_event_id uuid NOT NULL,
  event_id uuid NOT NULL,
  event_code varchar(64) NOT NULL,
  season_code varchar(64) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  points numeric(38,0) NOT NULL CHECK (points > 0),
  idempotency_key varchar(128) NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (app_id,score_event_id),
  UNIQUE (app_id,idempotency_key),
  FOREIGN KEY (app_id,event_id,event_code,season_code)
    REFERENCES social_game_season_events(app_id,event_id,event_code,season_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,event_id,app_user_id)
    REFERENCES social_game_event_player_scores(app_id,event_id,app_user_id)
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS social_game_event_score_events_player_history_idx
  ON social_game_event_score_events(app_id,app_user_id,created_at DESC,score_event_id DESC);

CREATE OR REPLACE FUNCTION social_validate_game_season_event_window()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE season_start timestamptz; season_end timestamptz;
BEGIN
  SELECT starts_at,ends_at INTO season_start,season_end
    FROM social_game_seasons WHERE app_id=NEW.app_id AND season_code=NEW.season_code;
  IF season_start IS NULL OR NEW.starts_at < season_start OR NEW.ends_at > season_end THEN
    RAISE EXCEPTION 'season event window must be contained in its season';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER social_game_season_event_window_guard
  BEFORE INSERT ON social_game_season_events
  FOR EACH ROW EXECUTE FUNCTION social_validate_game_season_event_window();

CREATE OR REPLACE FUNCTION social_reject_game_season_definition_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'game season and event definitions are immutable'; END;
$$;
CREATE TRIGGER social_game_season_immutable
  BEFORE UPDATE OR DELETE ON social_game_seasons
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_season_definition_mutation();
CREATE TRIGGER social_game_season_event_immutable
  BEFORE UPDATE OR DELETE ON social_game_season_events
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_season_definition_mutation();

CREATE OR REPLACE FUNCTION social_reject_game_event_score_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'game event score events are append-only'; END;
$$;
CREATE TRIGGER social_game_event_score_event_immutable
  BEFORE UPDATE OR DELETE ON social_game_event_score_events
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_event_score_event_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'social_game_seasons','social_game_season_events',
    'social_game_event_player_scores','social_game_event_score_events'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',t||'_tenant_select',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (app_id=social_current_app_id())',t||'_tenant_insert',t);
  END LOOP;
END $$;

CREATE POLICY social_game_event_player_scores_update
  ON social_game_event_player_scores FOR UPDATE
  USING (app_id=social_current_app_id())
  WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON social_game_seasons,social_game_season_events,
  social_game_event_player_scores,social_game_event_score_events FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT,INSERT ON social_game_seasons TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_season_events TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_event_player_scores TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_event_score_events TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
