import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { GameWalletService } from "../src/game-data/game-wallet.service.js";
import { GameRewardService } from "../src/game-data/game-reward.service.js";
import { PostgresGameWalletPersistence } from "../src/postgres/game-wallet.persistence.js";
import { PostgresGameRewardPersistence } from "../src/postgres/game-reward.persistence.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const databaseUrl = process.env.SOCIAL_CORE_ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
const capabilities: AppCapabilityChecker = { async assertEnabled() {}, async isEnabled() { return true; } };

test("PostgreSQL reward grants are atomic with wallet ledger and idempotent", { skip: !databaseUrl }, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const suffix = randomUUID().replaceAll("-", "");
  const appId = `reward-${suffix}` as AppId;
  const player = `reward-player-${suffix}` as AppUserId;
  const now = new Date();
  const wallet = new GameWalletService(new PostgresGameWalletPersistence(pool), capabilities);
  const rewards = new GameRewardService(new PostgresGameRewardPersistence(pool), wallet, capabilities);
  try {
    await pool.query(
      "INSERT INTO social_apps(app_id,slug,display_name,status,created_at,updated_at) VALUES($1,$2,$2,'active',$3,$3)",
      [appId, `reward-${suffix}`, now],
    );
    await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)", [appId, player]);
    await wallet.registerCurrency({ appId, code: "COIN", decimalPlaces: 0, displayName: "Coins" });
    await wallet.provisionSystemAccount({ appId, currencyCode: "COIN", accountKey: "rewards" });
    await rewards.register({
      appId, rewardCode: "daily.login", currencyCode: "COIN", amountMinor: "250",
      systemAccountKey: "rewards", description: "Daily login reward",
    });

    const input = { appId, appUserId: player, rewardCode: "daily.login", idempotencyKey: "daily-login-grant-001" };
    const [first, retry] = await Promise.all([rewards.grant(input), rewards.grant(input)]);
    assert.equal(first.grant.grantId, retry.grant.grantId);
    assert.equal(first.ledger.ledgerId, retry.ledger.ledgerId);
    assert.equal((await wallet.balance({ appId, appUserId: player, currencyCode: "COIN" })).balanceMinor, "250");
    assert.equal((await rewards.grant({ ...input, idempotencyKey: "daily-login-grant-002" })).grant.amountMinor, "250");
    assert.equal((await wallet.balance({ appId, appUserId: player, currencyCode: "COIN" })).balanceMinor, "500");

    // Direct wallet credits must reject the reserved marker before reaching persistence.
    await assert.rejects(
      () => wallet.credit({
        appId, appUserId: player, currencyCode: "COIN", amountMinor: "999",
        idempotencyKey: "reward-amount-mismatch-001", systemAccountKey: "rewards",
        metadata: { _rewardCode: "daily.login" },
      }),
      /Invalid amount, idempotency key, or metadata/,
    );
    assert.equal((await wallet.balance({ appId, appUserId: player, currencyCode: "COIN" })).balanceMinor, "500");

    // The database trigger independently rejects forged reward metadata on direct ledger inserts.
    await assert.rejects(
      () => pool.query(
        "INSERT INTO social_game_wallet_ledger(ledger_id,app_id,currency_code,idempotency_key,operation_kind,source_account_id,destination_account_id,amount_minor,request_hash,metadata) VALUES($1,$2::varchar,'COIN',$3,'credit',(SELECT account_id FROM social_game_wallet_accounts WHERE app_id=$2::varchar AND account_type='system'),(SELECT account_id FROM social_game_wallet_accounts WHERE app_id=$2::varchar AND account_type='player'),999,repeat('a',64),jsonb_build_object('_rewardCode','daily.login'))",
        [randomUUID(), appId, "forged-reward-ledger-001"],
      ),
      /does not match registered game reward/,
    );
    assert.equal((await rewards.get({ appId, rewardCode: "daily.login" })).amountMinor, "250");
  } finally {
    await pool.query("ALTER TABLE social_game_reward_definitions DISABLE TRIGGER social_game_reward_definition_immutable");
    await pool.query("ALTER TABLE social_game_reward_grants DISABLE TRIGGER social_game_reward_grant_immutable");
    await pool.query("ALTER TABLE social_game_wallet_ledger DISABLE TRIGGER social_game_wallet_ledger_immutable");
    try {
      await pool.query("DELETE FROM social_game_reward_grants WHERE app_id=$1", [appId]);
      await pool.query("DELETE FROM social_game_wallet_ledger WHERE app_id=$1", [appId]);
      await pool.query("DELETE FROM social_game_reward_definitions WHERE app_id=$1", [appId]);
    } finally {
      await pool.query("ALTER TABLE social_game_reward_definitions ENABLE TRIGGER social_game_reward_definition_immutable");
      await pool.query("ALTER TABLE social_game_reward_grants ENABLE TRIGGER social_game_reward_grant_immutable");
      await pool.query("ALTER TABLE social_game_wallet_ledger ENABLE TRIGGER social_game_wallet_ledger_immutable");
    }
    await pool.query("DELETE FROM social_game_wallet_accounts WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_game_wallet_currencies WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_app_accounts WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_apps WHERE app_id=$1", [appId]);
    await pool.end();
  }
});
