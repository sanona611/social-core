BEGIN;

-- Currency definitions are app-scoped and immutable. Amounts are integer
-- minor units; decimal_places controls display only, never arithmetic.
CREATE TABLE IF NOT EXISTS social_game_wallet_currencies (
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  currency_code varchar(16) NOT NULL CHECK (currency_code ~ '^[A-Z][A-Z0-9_]{0,15}$'),
  decimal_places smallint NOT NULL DEFAULT 0 CHECK (decimal_places BETWEEN 0 AND 6),
  display_name varchar(64) NOT NULL CHECK (length(display_name) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,currency_code)
);

-- A wallet account is either a player account or a trusted system account.
-- Player account keys are bound to an existing app account by a composite FK.
CREATE TABLE IF NOT EXISTS social_game_wallet_accounts (
  account_id uuid NOT NULL,
  app_id varchar(128) NOT NULL,
  currency_code varchar(16) NOT NULL,
  account_type varchar(16) NOT NULL CHECK (account_type IN ('player','system')),
  account_key varchar(128) NOT NULL CHECK (length(account_key) BETWEEN 1 AND 128),
  app_user_id varchar(128),
  balance_minor numeric(38,0) NOT NULL DEFAULT 0 CHECK (balance_minor >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,account_id),
  UNIQUE (app_id,currency_code,account_type,account_key),
  UNIQUE (app_id,currency_code,account_id),
  FOREIGN KEY (app_id,currency_code)
    REFERENCES social_game_wallet_currencies(app_id,currency_code) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,app_user_id)
    REFERENCES social_app_accounts(app_id,app_user_id) ON DELETE CASCADE,
  CHECK (
    (account_type='player' AND app_user_id IS NOT NULL AND account_key=app_user_id)
    OR (account_type='system' AND app_user_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS social_game_wallet_accounts_owner_idx
  ON social_game_wallet_accounts(app_id,app_user_id,currency_code)
  WHERE account_type='player';

-- One immutable journal row represents a balanced double-entry movement:
-- amount_minor is debited from source and credited to destination.
CREATE TABLE IF NOT EXISTS social_game_wallet_ledger (
  ledger_id uuid NOT NULL,
  app_id varchar(128) NOT NULL REFERENCES social_apps(app_id) ON DELETE CASCADE,
  currency_code varchar(16) NOT NULL,
  idempotency_key varchar(128) NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  operation_kind varchar(16) NOT NULL CHECK (operation_kind IN ('credit','debit','transfer')),
  source_account_id uuid NOT NULL,
  destination_account_id uuid NOT NULL,
  amount_minor numeric(38,0) NOT NULL CHECK (amount_minor > 0),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata)='object' AND octet_length(metadata::text)<=4096),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id,ledger_id),
  UNIQUE (app_id,idempotency_key),
  FOREIGN KEY (app_id,currency_code,source_account_id)
    REFERENCES social_game_wallet_accounts(app_id,currency_code,account_id) ON DELETE RESTRICT,
  FOREIGN KEY (app_id,currency_code,destination_account_id)
    REFERENCES social_game_wallet_accounts(app_id,currency_code,account_id) ON DELETE RESTRICT,
  CHECK (source_account_id <> destination_account_id)
);
CREATE INDEX IF NOT EXISTS social_game_wallet_ledger_player_history_idx
  ON social_game_wallet_ledger(app_id,created_at DESC,ledger_id DESC);

CREATE OR REPLACE FUNCTION social_validate_game_wallet_ledger_accounts()
RETURNS trigger LANGUAGE plpgsql AS $
DECLARE source_type text; destination_type text;
BEGIN
  SELECT account_type INTO source_type
    FROM social_game_wallet_accounts
    WHERE app_id=NEW.app_id AND currency_code=NEW.currency_code
      AND account_id=NEW.source_account_id;
  SELECT account_type INTO destination_type
    FROM social_game_wallet_accounts
    WHERE app_id=NEW.app_id AND currency_code=NEW.currency_code
      AND account_id=NEW.destination_account_id;
  IF source_type IS NULL OR destination_type IS NULL THEN
    RAISE EXCEPTION 'wallet ledger account does not exist';
  END IF;
  IF (NEW.operation_kind='credit' AND NOT (source_type='system' AND destination_type='player'))
    OR (NEW.operation_kind='debit' AND NOT (source_type='player' AND destination_type='system'))
    OR (NEW.operation_kind='transfer' AND NOT (source_type='player' AND destination_type='player')) THEN
    RAISE EXCEPTION 'wallet ledger account types do not match operation kind';
  END IF;
  RETURN NEW;
END;
$;
DROP TRIGGER IF EXISTS social_game_wallet_ledger_validate_accounts ON social_game_wallet_ledger;
CREATE TRIGGER social_game_wallet_ledger_validate_accounts
  BEFORE INSERT ON social_game_wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION social_validate_game_wallet_ledger_accounts();

CREATE OR REPLACE FUNCTION social_reject_game_wallet_ledger_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'game wallet ledger is append-only';
END;
$$;
DROP TRIGGER IF EXISTS social_game_wallet_ledger_immutable ON social_game_wallet_ledger;
CREATE TRIGGER social_game_wallet_ledger_immutable
  BEFORE UPDATE OR DELETE ON social_game_wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_wallet_ledger_mutation();

CREATE OR REPLACE FUNCTION social_reject_game_wallet_currency_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'game wallet currency definitions are immutable';
END;
$$;
DROP TRIGGER IF EXISTS social_game_wallet_currency_immutable ON social_game_wallet_currencies;
CREATE TRIGGER social_game_wallet_currency_immutable
  BEFORE UPDATE ON social_game_wallet_currencies
  FOR EACH ROW EXECUTE FUNCTION social_reject_game_wallet_currency_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'social_game_wallet_currencies',
    'social_game_wallet_accounts',
    'social_game_wallet_ledger'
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

CREATE POLICY social_game_wallet_currency_insert
  ON social_game_wallet_currencies FOR INSERT
  WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_wallet_account_insert
  ON social_game_wallet_accounts FOR INSERT
  WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_wallet_account_update
  ON social_game_wallet_accounts FOR UPDATE
  USING (app_id=social_current_app_id())
  WITH CHECK (app_id=social_current_app_id());
CREATE POLICY social_game_wallet_ledger_insert
  ON social_game_wallet_ledger FOR INSERT
  WITH CHECK (app_id=social_current_app_id());

REVOKE ALL ON
  social_game_wallet_currencies,
  social_game_wallet_accounts,
  social_game_wallet_ledger
FROM PUBLIC;

DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format(
        'GRANT SELECT,INSERT ON social_game_wallet_currencies TO %I',
        target.role_name
      );
      EXECUTE format(
        'GRANT SELECT,INSERT,UPDATE ON social_game_wallet_accounts TO %I',
        target.role_name
      );
      EXECUTE format(
        'GRANT SELECT,INSERT ON social_game_wallet_ledger TO %I',
        target.role_name
      );
    END IF;
  END LOOP;
END $$;

COMMIT;
