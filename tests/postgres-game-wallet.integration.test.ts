import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { GameWalletService } from "../src/game-data/game-wallet.service.js";
import { PostgresGameWalletPersistence } from "../src/postgres/game-wallet.persistence.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const databaseUrl = process.env.SOCIAL_CORE_ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
const capabilities: AppCapabilityChecker = { async assertEnabled() {}, async isEnabled() { return true; } };

test("PostgreSQL wallet is atomic, app-scoped, immutable, and idempotent under concurrency", { skip: !databaseUrl }, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  const suffix = randomUUID().replaceAll("-", "");
  const appA = `wal-a-${suffix}` as AppId, appB = `wal-b-${suffix}` as AppId;
  const alice = `wal-alice-${suffix}` as AppUserId, bob = `wal-bob-${suffix}` as AppUserId;
  const role = `sc_wal_${suffix.slice(0, 18)}`;
  const now = new Date();
  let roleCreated = false;
  const service = new GameWalletService(new PostgresGameWalletPersistence(pool), capabilities);
  try {
    await pool.query(`INSERT INTO social_apps(app_id,slug,display_name,status,created_at,updated_at)
      VALUES($1,$2,$2,'active',$5,$5),($3,$4,$4,'active',$5,$5)`,
      [appA, `wallet-a-${suffix}`, appB, `wallet-b-${suffix}`, now]);
    await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$3),($1,$4),($2,$3)", [appA, appB, alice, bob]);
    for (const appId of [appA, appB]) {
      await service.registerCurrency({ appId, code: "COIN", decimalPlaces: 0, displayName: "Coins" });
      await service.provisionSystemAccount({ appId, currencyCode: "COIN", accountKey: "treasury" });
    }

    const credit = { appId: appA, appUserId: alice, currencyCode: "COIN", amountMinor: "1000", idempotencyKey: "wallet-credit-alice-001", systemAccountKey: "treasury" };
    const [one, two] = await Promise.all([service.credit(credit), service.credit(credit)]);
    assert.equal(one.ledgerId, two.ledgerId);
    await assert.rejects(() => service.credit({ ...credit, amountMinor: "1001" }), { code: "GAME_WALLET_CONFLICT" });

    await assert.rejects(
      () => service.debit({ ...credit, amountMinor: "1001", idempotencyKey: "wallet-debit-too-much-001" }),
      { code: "GAME_WALLET_CONFLICT" }
    );
    assert.equal((await service.balance({ appId: appA, appUserId: alice, currencyCode: "COIN" })).balanceMinor, "1000");

    await service.credit({ ...credit, appUserId: bob, amountMinor: "500", idempotencyKey: "wallet-credit-bob-001" });
    await Promise.all([
      service.transfer({ appId: appA, fromUserId: alice, toUserId: bob, currencyCode: "COIN", amountMinor: "100", idempotencyKey: "wallet-transfer-a-b-001" }),
      service.transfer({ appId: appA, fromUserId: bob, toUserId: alice, currencyCode: "COIN", amountMinor: "50", idempotencyKey: "wallet-transfer-b-a-001" })
    ]);
    assert.equal((await service.balance({ appId: appA, appUserId: alice, currencyCode: "COIN" })).balanceMinor, "950");
    assert.equal((await service.balance({ appId: appA, appUserId: bob, currencyCode: "COIN" })).balanceMinor, "550");
    assert.equal((await service.balance({ appId: appB, appUserId: alice, currencyCode: "COIN" })).balanceMinor, "0");

    const history = await service.history({ appId: appA, appUserId: alice, currencyCode: "COIN" });
    assert.equal(history.length, 3);

    await assert.rejects(
      () => pool.query("UPDATE social_game_wallet_ledger SET amount_minor=amount_minor WHERE app_id=$1", [appA]),
      /append-only/
    );
    await assert.rejects(
      () => pool.query("UPDATE social_game_wallet_currencies SET display_name='Changed' WHERE app_id=$1", [appA]),
      /immutable/
    );

    await pool.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`);
    roleCreated = true;
    const db = await pool.query("SELECT current_database() AS name");
    await pool.query(`GRANT CONNECT ON DATABASE "${db.rows[0].name}" TO "${role}"`);
    await pool.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    await pool.query("INSERT INTO social_app_runtime_roles(role_name,app_id) VALUES($1,$2)", [role, appA]);
    await pool.query(`GRANT SELECT ON social_game_wallet_currencies,social_game_wallet_accounts,social_game_wallet_ledger TO "${role}"`);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET SESSION AUTHORIZATION "${role}"`);
      const visible = await client.query("SELECT DISTINCT app_id FROM social_game_wallet_accounts");
      assert.ok(visible.rows.length > 0 && visible.rows.every(row => row.app_id === appA));
      await assert.rejects(
        () => client.query("UPDATE social_game_wallet_accounts SET balance_minor=balance_minor+1 WHERE app_id=$1", [appA]),
        (error: unknown) => (error as { code?: string }).code === "42501"
      );
    } finally {
      try { await client.query("ROLLBACK"); } catch {}
      try { await client.query("RESET SESSION AUTHORIZATION"); } catch {}
      client.release();
    }
  } finally {
    await pool.query("DELETE FROM social_app_runtime_roles WHERE role_name=$1", [role]);
    await pool.query("ALTER TABLE social_game_wallet_ledger DISABLE TRIGGER social_game_wallet_ledger_immutable");
    try {
      await pool.query("DELETE FROM social_game_wallet_ledger WHERE app_id IN ($1,$2)", [appA, appB]);
    } finally {
      await pool.query("ALTER TABLE social_game_wallet_ledger ENABLE TRIGGER social_game_wallet_ledger_immutable");
    }
    await pool.query("DELETE FROM social_game_wallet_accounts WHERE app_id IN ($1,$2)", [appA, appB]);
    await pool.query("DELETE FROM social_game_wallet_currencies WHERE app_id IN ($1,$2)", [appA, appB]);
    await pool.query("DELETE FROM social_app_accounts WHERE app_id IN ($1,$2)", [appA, appB]);
    await pool.query("DELETE FROM social_apps WHERE app_id IN ($1,$2)", [appA, appB]);
    if (roleCreated) {
      await pool.query(`REVOKE ALL PRIVILEGES ON social_game_wallet_currencies,social_game_wallet_accounts,social_game_wallet_ledger FROM "${role}"`);
      const db = await pool.query("SELECT current_database() AS name");
      await pool.query(`REVOKE CONNECT ON DATABASE "${db.rows[0].name}" FROM "${role}"`);
      await pool.query(`REVOKE USAGE ON SCHEMA public FROM "${role}"`);
      await pool.query(`DROP ROLE IF EXISTS "${role}"`);
    }
    await pool.end();
  }
});
