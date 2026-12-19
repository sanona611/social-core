BEGIN;

CREATE TABLE social_game_event_settlements (
  app_id varchar(128) NOT NULL,
  settlement_id uuid NOT NULL,
  season_code varchar(64) NOT NULL,
  event_code varchar(64) NOT NULL,
  actor_id varchar(128) NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
  participant_count integer NOT NULL CHECK (participant_count BETWEEN 0 AND 10000),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (app_id,settlement_id),
  UNIQUE (app_id,season_code,event_code),
  FOREIGN KEY (app_id,season_code,event_code)
    REFERENCES social_game_season_events(app_id,season_code,event_code) ON DELETE RESTRICT
);

CREATE TABLE social_game_event_settlement_entries (
  app_id varchar(128) NOT NULL,
  settlement_id uuid NOT NULL,
  app_user_id varchar(128) NOT NULL,
  rank integer NOT NULL CHECK (rank BETWEEN 1 AND 10000),
  score numeric(38,0) NOT NULL CHECK (score >= 0),
  reward_code varchar(64) CHECK (reward_code IS NULL OR length(reward_code) BETWEEN 1 AND 64),
  grant_id uuid,
  ledger_id uuid,
  PRIMARY KEY (app_id,settlement_id,app_user_id),
  FOREIGN KEY (app_id,settlement_id)
    REFERENCES social_game_event_settlements(app_id,settlement_id) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,grant_id)
    REFERENCES social_game_reward_grants(app_id,grant_id) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,ledger_id)
    REFERENCES social_game_wallet_ledger(app_id,ledger_id) ON DELETE RESTRICT,
  CHECK ((grant_id IS NULL AND ledger_id IS NULL) OR (grant_id IS NOT NULL AND ledger_id IS NOT NULL))
);
CREATE INDEX social_game_event_settlement_pending_idx
  ON social_game_event_settlement_entries(app_id,settlement_id,rank,app_user_id)
  WHERE reward_code IS NOT NULL AND grant_id IS NULL;

CREATE OR REPLACE FUNCTION social_reject_game_event_settlement_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'game event settlements are immutable'; END;
$$;
CREATE TRIGGER social_game_event_settlement_immutable
  BEFORE UPDATE OR DELETE ON social_game_event_settlements
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_event_settlement_mutation();

CREATE OR REPLACE FUNCTION social_guard_game_event_settlement_entry_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'game event settlement entries are immutable'; END IF;
  IF OLD.app_id IS DISTINCT FROM NEW.app_id
    OR OLD.settlement_id IS DISTINCT FROM NEW.settlement_id
    OR OLD.app_user_id IS DISTINCT FROM NEW.app_user_id
    OR OLD.rank IS DISTINCT FROM NEW.rank
    OR OLD.score IS DISTINCT FROM NEW.score
    OR OLD.reward_code IS DISTINCT FROM NEW.reward_code
    OR OLD.grant_id IS NOT NULL OR OLD.ledger_id IS NOT NULL
    OR NEW.grant_id IS NULL OR NEW.ledger_id IS NULL THEN
    RAISE EXCEPTION 'only a pending settlement reward may transition to granted';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER social_game_event_settlement_entry_guard
  BEFORE UPDATE OR DELETE ON social_game_event_settlement_entries
  FOR EACH ROW EXECUTE FUNCTION social_guard_game_event_settlement_entry_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['social_game_event_settlements','social_game_event_settlement_entries']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',t||'_tenant_select',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (app_id=social_current_app_id())',t||'_tenant_insert',t);
  END LOOP;
END $$;
CREATE POLICY social_game_event_settlement_entries_update
  ON social_game_event_settlement_entries FOR UPDATE
  USING (app_id=social_current_app_id()) WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON social_game_event_settlements,social_game_event_settlement_entries FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT,INSERT ON social_game_event_settlements TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_event_settlement_entries TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
),
  grant_id uuid,
  ledger_id uuid,
  PRIMARY KEY (app_id,settlement_id,app_user_id),
  FOREIGN KEY (app_id,settlement_id)
    REFERENCES social_game_event_settlements(app_id,settlement_id) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT,
  CHECK ((grant_id IS NULL AND ledger_id IS NULL) OR (grant_id IS NOT NULL AND ledger_id IS NOT NULL))
);
CREATE INDEX social_game_event_settlement_pending_idx
  ON social_game_event_settlement_entries(app_id,settlement_id,rank,app_user_id)
  WHERE reward_code IS NOT NULL AND grant_id IS NULL;

CREATE OR REPLACE FUNCTION social_reject_game_event_settlement_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'game event settlements are immutable'; END;
$$;
CREATE TRIGGER social_game_event_settlement_immutable
  BEFORE UPDATE OR DELETE ON social_game_event_settlements
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_event_settlement_mutation();

CREATE OR REPLACE FUNCTION social_guard_game_event_settlement_entry_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'game event settlement entries are immutable'; END IF;
  IF OLD.app_id IS DISTINCT FROM NEW.app_id
    OR OLD.settlement_id IS DISTINCT FROM NEW.settlement_id
    OR OLD.app_user_id IS DISTINCT FROM NEW.app_user_id
    OR OLD.rank IS DISTINCT FROM NEW.rank
    OR OLD.score IS DISTINCT FROM NEW.score
    OR OLD.reward_code IS DISTINCT FROM NEW.reward_code
    OR OLD.grant_id IS NOT NULL OR OLD.ledger_id IS NOT NULL
    OR NEW.grant_id IS NULL OR NEW.ledger_id IS NULL THEN
    RAISE EXCEPTION 'only a pending settlement reward may transition to granted';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER social_game_event_settlement_entry_guard
  BEFORE UPDATE OR DELETE ON social_game_event_settlement_entries
  FOR EACH ROW EXECUTE FUNCTION social_guard_game_event_settlement_entry_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['social_game_event_settlements','social_game_event_settlement_entries']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',t||'_tenant_select',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (app_id=social_current_app_id())',t||'_tenant_insert',t);
  END LOOP;
END $$;
CREATE POLICY social_game_event_settlement_entries_update
  ON social_game_event_settlement_entries FOR UPDATE
  USING (app_id=social_current_app_id()) WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON social_game_event_settlements,social_game_event_settlement_entries FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT,INSERT ON social_game_event_settlements TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_event_settlement_entries TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
),
  grant_id uuid,
  ledger_id uuid,
  PRIMARY KEY (app_id,settlement_id,app_user_id),
  FOREIGN KEY (app_id,settlement_id)
    REFERENCES social_game_event_settlements(app_id,settlement_id) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,grant_id)
    REFERENCES social_game_reward_grants(app_id,grant_id) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,ledger_id)
    REFERENCES social_game_wallet_ledger(app_id,ledger_id) ON DELETE RESTRICT,
  CHECK ((grant_id IS NULL AND ledger_id IS NULL) OR (grant_id IS NOT NULL AND ledger_id IS NOT NULL))
);
CREATE INDEX social_game_event_settlement_pending_idx
  ON social_game_event_settlement_entries(app_id,settlement_id,rank,app_user_id)
  WHERE reward_code IS NOT NULL AND grant_id IS NULL;

CREATE OR REPLACE FUNCTION social_reject_game_event_settlement_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'game event settlements are immutable'; END;
$$;
CREATE TRIGGER social_game_event_settlement_immutable
  BEFORE UPDATE OR DELETE ON social_game_event_settlements
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_event_settlement_mutation();

CREATE OR REPLACE FUNCTION social_guard_game_event_settlement_entry_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'game event settlement entries are immutable'; END IF;
  IF OLD.app_id IS DISTINCT FROM NEW.app_id
    OR OLD.settlement_id IS DISTINCT FROM NEW.settlement_id
    OR OLD.app_user_id IS DISTINCT FROM NEW.app_user_id
    OR OLD.rank IS DISTINCT FROM NEW.rank
    OR OLD.score IS DISTINCT FROM NEW.score
    OR OLD.reward_code IS DISTINCT FROM NEW.reward_code
    OR OLD.grant_id IS NOT NULL OR OLD.ledger_id IS NOT NULL
    OR NEW.grant_id IS NULL OR NEW.ledger_id IS NULL THEN
    RAISE EXCEPTION 'only a pending settlement reward may transition to granted';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER social_game_event_settlement_entry_guard
  BEFORE UPDATE OR DELETE ON social_game_event_settlement_entries
  FOR EACH ROW EXECUTE FUNCTION social_guard_game_event_settlement_entry_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['social_game_event_settlements','social_game_event_settlement_entries']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',t||'_tenant_select',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (app_id=social_current_app_id())',t||'_tenant_insert',t);
  END LOOP;
END $$;
CREATE POLICY social_game_event_settlement_entries_update
  ON social_game_event_settlement_entries FOR UPDATE
  USING (app_id=social_current_app_id()) WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON social_game_event_settlements,social_game_event_settlement_entries FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT,INSERT ON social_game_event_settlements TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_event_settlement_entries TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
),
  grant_id uuid,
  ledger_id uuid,
  PRIMARY KEY (app_id,settlement_id,app_user_id),
  FOREIGN KEY (app_id,settlement_id)
    REFERENCES social_game_event_settlements(app_id,settlement_id) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT,
  CHECK ((grant_id IS NULL AND ledger_id IS NULL) OR (grant_id IS NOT NULL AND ledger_id IS NOT NULL))
);
CREATE INDEX social_game_event_settlement_pending_idx
  ON social_game_event_settlement_entries(app_id,settlement_id,rank,app_user_id)
  WHERE reward_code IS NOT NULL AND grant_id IS NULL;

CREATE OR REPLACE FUNCTION social_reject_game_event_settlement_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'game event settlements are immutable'; END;
$$;
CREATE TRIGGER social_game_event_settlement_immutable
  BEFORE UPDATE OR DELETE ON social_game_event_settlements
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_event_settlement_mutation();

CREATE OR REPLACE FUNCTION social_guard_game_event_settlement_entry_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'game event settlement entries are immutable'; END IF;
  IF OLD.app_id IS DISTINCT FROM NEW.app_id
    OR OLD.settlement_id IS DISTINCT FROM NEW.settlement_id
    OR OLD.app_user_id IS DISTINCT FROM NEW.app_user_id
    OR OLD.rank IS DISTINCT FROM NEW.rank
    OR OLD.score IS DISTINCT FROM NEW.score
    OR OLD.reward_code IS DISTINCT FROM NEW.reward_code
    OR OLD.grant_id IS NOT NULL OR OLD.ledger_id IS NOT NULL
    OR NEW.grant_id IS NULL OR NEW.ledger_id IS NULL THEN
    RAISE EXCEPTION 'only a pending settlement reward may transition to granted';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER social_game_event_settlement_entry_guard
  BEFORE UPDATE OR DELETE ON social_game_event_settlement_entries
  FOR EACH ROW EXECUTE FUNCTION social_guard_game_event_settlement_entry_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['social_game_event_settlements','social_game_event_settlement_entries']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',t||'_tenant_select',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (app_id=social_current_app_id())',t||'_tenant_insert',t);
  END LOOP;
END $$;
CREATE POLICY social_game_event_settlement_entries_update
  ON social_game_event_settlement_entries FOR UPDATE
  USING (app_id=social_current_app_id()) WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON social_game_event_settlements,social_game_event_settlement_entries FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT,INSERT ON social_game_event_settlements TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON social_game_event_settlement_entries TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
