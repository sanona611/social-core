BEGIN;

-- Wallet balances are derived state. Only inserting a validated ledger movement
-- may change them; runtime roles must not be able to edit balances directly.
CREATE OR REPLACE FUNCTION public.social_apply_game_wallet_ledger_balance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE affected integer;
BEGIN
  UPDATE public.social_game_wallet_accounts
    SET balance_minor = balance_minor - NEW.amount_minor,
        updated_at = NEW.created_at
    WHERE app_id = NEW.app_id
      AND currency_code = NEW.currency_code
      AND account_id = NEW.source_account_id
      AND (account_type = 'system' OR balance_minor >= NEW.amount_minor);
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN
    RAISE EXCEPTION 'wallet source account is missing or has insufficient funds'
      USING ERRCODE = '23514';
  END IF;

  UPDATE public.social_game_wallet_accounts
    SET balance_minor = balance_minor + NEW.amount_minor,
        updated_at = NEW.created_at
    WHERE app_id = NEW.app_id
      AND currency_code = NEW.currency_code
      AND account_id = NEW.destination_account_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN
    RAISE EXCEPTION 'wallet destination account does not exist'
      USING ERRCODE = '23503';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.social_apply_game_wallet_ledger_balance() FROM PUBLIC;

DROP TRIGGER IF EXISTS social_game_wallet_ledger_apply_balances ON social_game_wallet_ledger;
CREATE TRIGGER social_game_wallet_ledger_apply_balances
  AFTER INSERT ON social_game_wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION public.social_apply_game_wallet_ledger_balance();

REVOKE UPDATE ON social_game_wallet_accounts FROM PUBLIC;
DO $$
DECLARE target record;
BEGIN
  FOR target IN SELECT role_name FROM social_app_runtime_roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=target.role_name) THEN
      EXECUTE format('REVOKE UPDATE ON social_game_wallet_accounts FROM %I',target.role_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
