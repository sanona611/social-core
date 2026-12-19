BEGIN;

CREATE TABLE IF NOT EXISTS social_game_progression_tracks (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  track_code varchar(64) NOT NULL CHECK (track_code ~ '^[a-z][a-z0-9._-]{0,63}$'),
  level_thresholds numeric(38,0)[] NOT NULL,
  description varchar(160) NOT NULL CHECK (length(description) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,track_code),
  CHECK (cardinality(level_thresholds) BETWEEN 1 AND 1000),
  CHECK (array_ndims(level_thresholds) = 1 AND array_lower(level_thresholds,1) = 1),
  CHECK (level_thresholds[1] = 0),
  CHECK (array_position(level_thresholds,NULL) IS NULL)
);

CREATE OR REPLACE FUNCTION social_validate_game_progression_thresholds()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i integer;
BEGIN
  IF cardinality(NEW.level_thresholds) < 1 OR cardinality(NEW.level_thresholds) > 1000
    OR array_ndims(NEW.level_thresholds) <> 1 OR array_lower(NEW.level_thresholds,1) <> 1
    OR NEW.level_thresholds[1] <> 0 THEN
    RAISE EXCEPTION 'progression thresholds must start at zero and contain 1..1000 levels';
  END IF;
  FOR i IN 2..cardinality(NEW.level_thresholds) LOOP
    IF NEW.level_thresholds[i] <= NEW.level_thresholds[i-1] THEN
      RAISE EXCEPTION 'progression thresholds must be strictly increasing';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS social_game_progression_thresholds_validate ON social_game_progression_tracks;
CREATE TRIGGER social_game_progression_thresholds_validate
  BEFORE INSERT ON social_game_progression_tracks
  FOR EACH ROW EXECUTE FUNCTION social_validate_game_progression_thresholds();

CREATE OR REPLACE FUNCTION social_reject_game_progression_track_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'game progression track definitions are immutable';
END;
$$;
DROP TRIGGER IF EXISTS social_game_progression_track_immutable ON social_game_progression_tracks;
CREATE TRIGGER social_game_progression_track_immutable
  BEFORE UPDATE OR DELETE ON social_game_progression_tracks
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_progression_track_mutation();

CREATE TABLE IF NOT EXISTS social_game_player_progress (
  app_id varchar(128) NOT NULL,
  track_code varchar(64) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  total_xp numeric(38,0) NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,track_code,app_user_id),
  FOREIGN KEY (app_id,track_code)
    REFERENCES social_game_progression_tracks(app_id,track_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS social_game_progression_events (
  app_id varchar(128) NOT NULL,
  event_id uuid NOT NULL,
  track_code varchar(64) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  amount_xp numeric(38,0) NOT NULL CHECK (amount_xp > 0),
  idempotency_key varchar(128) NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata)='object' AND octet_length(metadata::text)<=3000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,event_id),
  UNIQUE (app_id,track_code,idempotency_key),
  FOREIGN KEY (app_id,track_code)
    REFERENCES social_game_progression_tracks(app_id,track_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS social_game_progression_events_player_history_idx
  ON social_game_progression_events(app_id,track_code,app_user_id,created_at DESC,event_id DESC);

CREATE OR REPLACE FUNCTION social_apply_game_progression_event()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO social_game_player_progress(app_id,track_code,app_user_id,total_xp,updated_at)
  VALUES(NEW.app_id,NEW.track_code,NEW.app_user_id,NEW.amount_xp,NEW.created_at)
  ON CONFLICT(app_id,track_code,app_user_id) DO UPDATE
    SET total_xp=social_game_player_progress.total_xp+EXCLUDED.total_xp,
        updated_at=GREATEST(social_game_player_progress.updated_at,EXCLUDED.updated_at);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS social_game_progression_event_apply ON social_game_progression_events;
CREATE TRIGGER social_game_progression_event_apply
  AFTER INSERT ON social_game_progression_events
  FOR EACH ROW EXECUTE FUNCTION social_apply_game_progression_event();

CREATE OR REPLACE FUNCTION social_reject_game_progression_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'game progression events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS social_game_progression_event_immutable ON social_game_progression_events;
CREATE TRIGGER social_game_progression_event_immutable
  BEFORE UPDATE OR DELETE ON social_game_progression_events
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_progression_event_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'social_game_progression_tracks',
    'social_game_player_progress',
    'social_game_progression_events'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',
      t||'_tenant_select',t
    );
  END LOOP;
END $$;

CREATE POLICY social_game_progression_track_insert
  ON social_game_progression_tracks FOR INSERT
  WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_progression_progress_insert
  ON social_game_player_progress FOR INSERT
  WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_progression_progress_update
  ON social_game_player_progress FOR UPDATE
  USING (app_id=social_current_app_id())
  WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_progression_event_insert
  ON social_game_progression_events FOR INSERT
  WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON social_game_progression_tracks,social_game_player_progress,social_game_progression_events FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT,INSERT ON social_game_progression_tracks TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_player_progress TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_progression_events TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
