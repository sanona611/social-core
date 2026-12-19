BEGIN;

CREATE TABLE social_game_event_operations (
  app_id varchar(128) NOT NULL,
  season_code varchar(64) NOT NULL,
  event_code varchar(64) NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  cancelled_at timestamptz,
  cancellation_reason varchar(500),
  capacity integer CHECK (capacity IS NULL OR capacity BETWEEN 1 AND 10000000),
  max_participations_per_player integer NOT NULL DEFAULT 1 CHECK (max_participations_per_player BETWEEN 1 AND 1000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,season_code,event_code),
  FOREIGN KEY (app_id,season_code,event_code)
    REFERENCES social_game_season_events(app_id,season_code,event_code) ON DELETE RESTRICT,
  CHECK ((cancelled_at IS NULL AND cancellation_reason IS NULL) OR
         (cancelled_at IS NOT NULL AND cancellation_reason IS NOT NULL AND length(btrim(cancellation_reason)) BETWEEN 1 AND 500))
);

CREATE TABLE social_game_event_participants (
  participation_id uuid PRIMARY KEY,
  app_id varchar(128) NOT NULL,
  season_code varchar(64) NOT NULL,
  event_code varchar(64) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  joined_at timestamptz NOT NULL,
  left_at timestamptz,
  FOREIGN KEY (app_id,season_code,event_code)
    REFERENCES social_game_season_events(app_id,season_code,event_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT,
  CHECK (left_at IS NULL OR left_at >= joined_at)
);
CREATE UNIQUE INDEX social_game_event_participants_one_active_idx
  ON social_game_event_participants(app_id,season_code,event_code,app_user_id)
  WHERE left_at IS NULL;
CREATE INDEX social_game_event_participants_active_idx
  ON social_game_event_participants(app_id,season_code,event_code,joined_at)
  WHERE left_at IS NULL;

CREATE TABLE social_game_event_operation_history (
  operation_id uuid PRIMARY KEY,
  app_id varchar(128) NOT NULL,
  season_code varchar(64) NOT NULL,
  event_code varchar(64) NOT NULL,
  actor_id varchar(128) NOT NULL,
  action varchar(64) NOT NULL CHECK (action IN ('event.enabled','event.disabled','event.cancelled','event.limits.updated')),
  details jsonb NOT NULL CHECK (jsonb_typeof(details)='object' AND octet_length(details::text)<=3000),
  created_at timestamptz NOT NULL,
  FOREIGN KEY (app_id,season_code,event_code)
    REFERENCES social_game_season_events(app_id,season_code,event_code) ON DELETE RESTRICT
);
CREATE INDEX social_game_event_operation_history_page_idx
  ON social_game_event_operation_history(app_id,season_code,event_code,created_at DESC,operation_id DESC);

CREATE OR REPLACE FUNCTION social_reject_game_event_operation_history_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'game event operation history is append-only'; END;
$$;
CREATE TRIGGER social_game_event_operation_history_immutable
  BEFORE UPDATE OR DELETE ON social_game_event_operation_history
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_event_operation_history_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'social_game_event_operations','social_game_event_participants','social_game_event_operation_history'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',t||'_tenant_select',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (app_id=social_current_app_id())',t||'_tenant_insert',t);
  END LOOP;
END $$;
CREATE POLICY social_game_event_operations_update ON social_game_event_operations
  FOR UPDATE USING (app_id=social_current_app_id()) WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_event_participants_update ON social_game_event_participants
  FOR UPDATE USING (app_id=social_current_app_id()) WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON social_game_event_operations,social_game_event_participants,social_game_event_operation_history FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_event_operations TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_event_participants TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_event_operation_history TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
