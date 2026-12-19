BEGIN;

CREATE TABLE IF NOT EXISTS social_game_reward_definitions (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  reward_code varchar(64) NOT NULL CHECK (reward_code ~ '^[a-z][a-z0-9._-]{0,63}$'),
  currency_code varchar(16) NOT NULL,
  amount_minor numeric(38,0) NOT NULL CHECK (amount_minor > 0),
  system_account_key varchar(64) NOT NULL CHECK (system_account_key ~ '^[a-z][a-z0-9._-]{0,63}$'),
  description varchar(160) NOT NULL CHECK (length(description) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,reward_code),
  FOREIGN KEY (app_id,currency_code)
    REFERENCES social_game_wallet_currencies(app_id,currency_code) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS social_game_reward_grants (
  app_id varchar(128) NOT NULL,
  grant_id uuid NOT NULL,
  reward_code varchar(64) NOT NULL,
  app_user_id varchar(128) NOT NULL,
  currency_code varchar(16) NOT NULL,
  amount_minor numeric(38,0) NOT NULL CHECK (amount_minor > 0),
  ledger_id uuid NOT NULL,
  idempotency_key varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,grant_id),
  UNIQUE (app_id,idempotency_key),
  UNIQUE (app_id,ledger_id),
  FOREIGN KEY (app_id,reward_code)
    REFERENCES social_game_reward_definitions(app_id,reward_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,ledger_id)
    REFERENCES social_game_wallet_ledger(app_id,ledger_id) DEFERRABLE INITIALLY DEFERRED
);

CREATE OR REPLACE FUNCTION social_validate_game_reward_ledger()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  reward social_game_reward_definitions%ROWTYPE;
  player_id varchar(128);
BEGIN
  IF NEW.metadata ? '_rewardCode' THEN
    IF NEW.operation_kind <> 'credit' THEN
      RAISE EXCEPTION 'game reward must be a wallet credit';
    END IF;
    SELECT * INTO reward FROM social_game_reward_definitions
      WHERE app_id=NEW.app_id AND reward_code=NEW.metadata->>'_rewardCode';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'registered game reward was not found';
    END IF;
    IF reward.currency_code <> NEW.currency_code OR reward.amount_minor <> NEW.amount_minor THEN
      RAISE EXCEPTION 'wallet movement does not match registered game reward';
    END IF;
    SELECT app_user_id INTO player_id FROM social_game_wallet_accounts
      WHERE app_id=NEW.app_id AND account_id=NEW.destination_account_id
        AND account_type='player';
    IF player_id IS NULL THEN
      RAISE EXCEPTION 'game reward destination must be a player account';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION social_record_game_reward_grant()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  reward_code_value varchar(64);
  player_id varchar(128);
BEGIN
  reward_code_value := NEW.metadata->>'_rewardCode';
  IF reward_code_value IS NOT NULL THEN
    SELECT app_user_id INTO player_id FROM social_game_wallet_accounts
      WHERE app_id=NEW.app_id AND account_id=NEW.destination_account_id;
    INSERT INTO social_game_reward_grants(
      app_id,grant_id,reward_code,app_user_id,currency_code,amount_minor,
      ledger_id,idempotency_key,created_at
    ) VALUES (
      NEW.app_id,NEW.ledger_id,reward_code_value,player_id,NEW.currency_code,
      NEW.amount_minor,NEW.ledger_id,NEW.idempotency_key,NEW.created_at
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS social_game_reward_validate_ledger ON social_game_wallet_ledger;
CREATE TRIGGER social_game_reward_validate_ledger
  BEFORE INSERT ON social_game_wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION social_validate_game_reward_ledger();
DROP TRIGGER IF EXISTS social_game_reward_record_grant ON social_game_wallet_ledger;
CREATE TRIGGER social_game_reward_record_grant
  AFTER INSERT ON social_game_wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION social_record_game_reward_grant();

CREATE OR REPLACE FUNCTION social_reject_game_reward_definition_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'game reward definitions are immutable';
END;
$$;
DROP TRIGGER IF EXISTS social_game_reward_definition_immutable ON social_game_reward_definitions;
CREATE TRIGGER social_game_reward_definition_immutable
  BEFORE UPDATE OR DELETE ON social_game_reward_definitions
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_reward_definition_mutation();

CREATE OR REPLACE FUNCTION social_reject_game_reward_grant_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'game reward grants are append-only';
END;
$$;
DROP TRIGGER IF EXISTS social_game_reward_grant_immutable ON social_game_reward_grants;
CREATE TRIGGER social_game_reward_grant_immutable
  BEFORE UPDATE OR DELETE ON social_game_reward_grants
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_reward_grant_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['social_game_reward_definitions','social_game_reward_grants']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (app_id=social_current_app_id())',
      t||'_tenant_select',t
    );
  END LOOP;
END $$;

CREATE POLICY social_game_reward_definition_insert
  ON social_game_reward_definitions FOR INSERT
  WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_reward_grant_insert
  ON social_game_reward_grants FOR INSERT
  WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON social_game_reward_definitions,social_game_reward_grants FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('GRANT SELECT,INSERT ON social_game_reward_definitions TO %I',target.role_name);
      EXECUTE format('GRANT SELECT,INSERT ON social_game_reward_grants TO %I',target.role_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
