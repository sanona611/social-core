BEGIN;

CREATE TABLE IF NOT EXISTS social_game_quest_definitions (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  quest_code varchar(64) NOT NULL CHECK (quest_code ~ '^[a-z][a-z0-9._-]{0,63}$'),
  description varchar(160) NOT NULL CHECK (length(description) BETWEEN 1 AND 160),
  progression_track_code varchar(64),
  xp_reward numeric(38,0) CHECK (xp_reward IS NULL OR xp_reward > 0),
  reward_code varchar(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,quest_code),
  CHECK ((progression_track_code IS NULL) = (xp_reward IS NULL)),
  FOREIGN KEY (app_id,progression_track_code)
    REFERENCES social_game_progression_tracks(app_id,track_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,reward_code)
    REFERENCES social_game_reward_definitions(app_id,reward_code) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS social_game_quest_objectives (
  app_id varchar(128) NOT NULL,
  quest_code varchar(64) NOT NULL,
  objective_code varchar(64) NOT NULL CHECK (objective_code ~ '^[a-z][a-z0-9._-]{0,63}$'),
  description varchar(160) NOT NULL CHECK (length(description) BETWEEN 1 AND 160),
  target_count numeric(38,0) NOT NULL CHECK (target_count > 0),
  position integer NOT NULL CHECK (position >= 0),
  PRIMARY KEY (app_id,quest_code,objective_code),
  UNIQUE (app_id,quest_code,position),
  FOREIGN KEY (app_id,quest_code)
    REFERENCES social_game_quest_definitions(app_id,quest_code) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS social_game_player_quests (
  app_id varchar(128) NOT NULL,
  quest_id uuid NOT NULL,
  quest_code varchar(64) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  status varchar(16) NOT NULL CHECK (status IN ('active','completed')),
  start_idempotency_key varchar(128) NOT NULL CHECK (length(start_idempotency_key) BETWEEN 8 AND 128),
  start_request_hash char(64) NOT NULL CHECK (start_request_hash ~ '^[0-9a-f]{64}$'),
  started_at timestamptz NOT NULL,
  completed_at timestamptz,
  PRIMARY KEY (app_id,quest_id),
  UNIQUE (app_id,quest_code,app_user_id),
  UNIQUE (app_id,quest_id,quest_code),
  UNIQUE (app_id,quest_id,quest_code,app_user_id),
  UNIQUE (app_id,start_idempotency_key),
  CHECK ((status='completed') = (completed_at IS NOT NULL)),
  FOREIGN KEY (app_id,quest_code)
    REFERENCES social_game_quest_definitions(app_id,quest_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS social_game_player_quests_history_idx
  ON social_game_player_quests(app_id,app_user_id,started_at DESC,quest_id DESC);

CREATE TABLE IF NOT EXISTS social_game_quest_objective_progress (
  app_id varchar(128) NOT NULL,
  quest_id uuid NOT NULL,
  quest_code varchar(64) NOT NULL,
  objective_code varchar(64) NOT NULL,
  progress_count numeric(38,0) NOT NULL CHECK (progress_count >= 0),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (app_id,quest_id,objective_code),
  FOREIGN KEY (app_id,quest_id,quest_code)
    REFERENCES social_game_player_quests(app_id,quest_id,quest_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,quest_code,objective_code)
    REFERENCES social_game_quest_objectives(app_id,quest_code,objective_code) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS social_game_quest_progress_events (
  app_id varchar(128) NOT NULL,
  event_id uuid NOT NULL,
  quest_id uuid NOT NULL,
  quest_code varchar(64) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  objective_code varchar(64) NOT NULL,
  amount numeric(38,0) NOT NULL CHECK (amount > 0),
  idempotency_key varchar(128) NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (app_id,event_id),
  UNIQUE (app_id,idempotency_key),
  FOREIGN KEY (app_id,quest_id,quest_code,app_user_id)
    REFERENCES social_game_player_quests(app_id,quest_id,quest_code,app_user_id) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,quest_code,objective_code)
    REFERENCES social_game_quest_objectives(app_id,quest_code,objective_code) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS social_game_quest_progress_events_player_history_idx
  ON social_game_quest_progress_events(app_id,app_user_id,created_at DESC,event_id DESC);

CREATE OR REPLACE FUNCTION social_reject_game_quest_definition_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'game quest definitions are immutable'; END;
$$;
CREATE OR REPLACE FUNCTION social_validate_game_player_quest_transition()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.app_id <> OLD.app_id OR NEW.quest_id <> OLD.quest_id
    OR NEW.quest_code <> OLD.quest_code OR NEW.app_user_id <> OLD.app_user_id
    OR NEW.start_idempotency_key <> OLD.start_idempotency_key
    OR NEW.start_request_hash <> OLD.start_request_hash OR NEW.started_at <> OLD.started_at THEN
    RAISE EXCEPTION 'game player quest identity is immutable';
  END IF;
  IF OLD.status <> 'active' OR NEW.status <> 'completed'
    OR NEW.completed_at IS NULL OR NEW.completed_at < OLD.started_at THEN
    RAISE EXCEPTION 'game player quest may only transition from active to completed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM social_game_quest_objectives o
    LEFT JOIN social_game_quest_objective_progress p
      ON p.app_id=o.app_id AND p.quest_code=o.quest_code
      AND p.objective_code=o.objective_code AND p.quest_id=OLD.quest_id
    WHERE o.app_id=OLD.app_id AND o.quest_code=OLD.quest_code
      AND COALESCE(p.progress_count,0)<o.target_count
  ) THEN
    RAISE EXCEPTION 'game player quest cannot complete before all objectives are satisfied';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION social_validate_game_quest_progress_update()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target numeric(38,0);
BEGIN
  IF NEW.app_id <> OLD.app_id OR NEW.quest_id <> OLD.quest_id
    OR NEW.quest_code <> OLD.quest_code OR NEW.objective_code <> OLD.objective_code
    OR NEW.progress_count < OLD.progress_count OR NEW.updated_at < OLD.updated_at THEN
    RAISE EXCEPTION 'game quest progress must be monotonic and retain its identity';
  END IF;
  SELECT target_count INTO target FROM social_game_quest_objectives
    WHERE app_id=NEW.app_id AND quest_code=NEW.quest_code AND objective_code=NEW.objective_code;
  IF target IS NULL OR NEW.progress_count > target THEN
    RAISE EXCEPTION 'game quest progress cannot exceed its objective target';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS social_game_player_quest_transition_guard ON social_game_player_quests;
CREATE TRIGGER social_game_player_quest_transition_guard
  BEFORE UPDATE ON social_game_player_quests
  FOR EACH ROW EXECUTE FUNCTION social_validate_game_player_quest_transition();
DROP TRIGGER IF EXISTS social_game_quest_progress_monotonic_guard ON social_game_quest_objective_progress;
CREATE TRIGGER social_game_quest_progress_monotonic_guard
  BEFORE UPDATE ON social_game_quest_objective_progress
  FOR EACH ROW EXECUTE FUNCTION social_validate_game_quest_progress_update();

CREATE OR REPLACE FUNCTION social_reject_game_quest_progress_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'game quest progress events are append-only'; END;
$$;
DROP TRIGGER IF EXISTS social_game_quest_definition_immutable ON social_game_quest_definitions;
CREATE TRIGGER social_game_quest_definition_immutable
  BEFORE UPDATE OR DELETE ON social_game_quest_definitions
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_quest_definition_mutation();
DROP TRIGGER IF EXISTS social_game_quest_objective_immutable ON social_game_quest_objectives;
CREATE TRIGGER social_game_quest_objective_immutable
  BEFORE UPDATE OR DELETE ON social_game_quest_objectives
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_quest_definition_mutation();
DROP TRIGGER IF EXISTS social_game_quest_progress_event_immutable ON social_game_quest_progress_events;
CREATE TRIGGER social_game_quest_progress_event_immutable
  BEFORE UPDATE OR DELETE ON social_game_quest_progress_events
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_quest_progress_event_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'social_game_quest_definitions','social_game_quest_objectives',
    'social_game_player_quests','social_game_quest_objective_progress',
    'social_game_quest_progress_events'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',
      t||'_tenant_select',t
    );
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR INSERT WITH CHECK (app_id=social_current_app_id())',
      t||'_tenant_insert',t
    );
  END LOOP;
END $$;

CREATE POLICY social_game_player_quest_update
  ON social_game_player_quests FOR UPDATE
  USING (app_id=social_current_app_id())
  WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_quest_objective_progress_update
  ON social_game_quest_objective_progress FOR UPDATE
  USING (app_id=social_current_app_id())
  WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON social_game_quest_definitions,social_game_quest_objectives,
  social_game_player_quests,social_game_quest_objective_progress,
  social_game_quest_progress_events FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT,INSERT ON social_game_quest_definitions TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_quest_objectives TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_player_quests TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_quest_objective_progress TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_quest_progress_events TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
