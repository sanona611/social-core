import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { GameWalletService } from "../src/game-data/game-wallet.service.js";
import { GameRewardService } from "../src/game-data/game-reward.service.js";
import { GameSeasonsEventsService } from "../src/game-data/game-seasons-events.service.js";
import { GameLiveOperationsService } from "../src/game-data/game-live-operations.service.js";
import { GameEventSettlementService } from "../src/game-data/game-event-settlement.service.js";
import { PostgresGameWalletPersistence } from "../src/postgres/game-wallet.persistence.js";
import { PostgresGameRewardPersistence } from "../src/postgres/game-reward.persistence.js";
import { PostgresGameSeasonsEventsPersistence } from "../src/postgres/game-seasons-events.persistence.js";
import { PostgresGameLiveOperationsPersistence } from "../src/postgres/game-live-operations.persistence.js";
import { PostgresGameEventSettlementPersistence } from "../src/postgres/game-event-settlement.persistence.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const databaseUrl = process.env.SOCIAL_CORE_ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
const capabilities: AppCapabilityChecker = { async assertEnabled() {}, async isEnabled() { return true; } };

test("PostgreSQL event settlement snapshots competition ranks and distributes rewards idempotently", { skip: !databaseUrl }, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  const suffix = randomUUID().replaceAll("-", "");
  const appId = `settlement-${suffix}` as AppId;
  const players = [1,2,3].map(n => `settlement-player-${n}-${suffix}` as AppUserId);
  let clock = new Date("2026-01-15T12:00:00.000Z");
  const wallet = new GameWalletService(new PostgresGameWalletPersistence(pool), capabilities, () => clock);
  const rewards = new GameRewardService(new PostgresGameRewardPersistence(pool), wallet, capabilities, () => clock);
  const seasons = new GameSeasonsEventsService(new PostgresGameSeasonsEventsPersistence(pool), capabilities, () => clock);
  const live = new GameLiveOperationsService(new PostgresGameLiveOperationsPersistence(pool), capabilities, () => clock);
  const settlements = new GameEventSettlementService(new PostgresGameEventSettlementPersistence(pool), rewards, capabilities, () => clock);
  const actorId = `operator-${suffix}`;
  try {
    await pool.query(
      "INSERT INTO social_apps(app_id,slug,display_name,status,created_at,updated_at) VALUES($1,$2,$2,'active',$3,$3)",
      [appId, `settlement-${suffix}`, clock],
    );
    for (const player of players) {
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)", [appId, player]);
    }
    await wallet.registerCurrency({ appId, code: "COIN", decimalPlaces: 0, displayName: "Coins" });
    await wallet.provisionSystemAccount({ appId, currencyCode: "COIN", accountKey: "event-prizes" });
    await rewards.register({
      appId, rewardCode: "event.winner", currencyCode: "COIN", amountMinor: "100",
      systemAccountKey: "event-prizes", description: "Event winner reward",
    });
    await seasons.registerSeason({
      appId, seasonCode: "winter", title: "Winter", timezone: "UTC",
      startsAt: new Date("2026-01-01T00:00:00Z"), endsAt: new Date("2026-02-01T00:00:00Z"),
    });
    await seasons.registerEvent({
      appId, seasonCode: "winter", eventCode: "finale", title: "Finale",
      startsAt: new Date("2026-01-10T00:00:00Z"), endsAt: new Date("2026-01-20T00:00:00Z"),
    });
    for (const player of players) {
      await live.join({ appId, seasonCode: "winter", eventCode: "finale", appUserId: player });
    }
    for (let i=0;i<players.length;i++) {
      await seasons.recordScore({
        appId, appUserId: players[i]!, seasonCode: "winter", eventCode: "finale",
        points: i < 2 ? "100" : "50", idempotencyKey: `settlement-score-${i}-${suffix}`,
      });
    }
    clock = new Date("2026-01-21T00:00:00.000Z");
    const input = {
      appId, seasonCode: "winter", eventCode: "finale", actorId,
      tiers: [{ fromRank: 1, toRank: 1, rewardCode: "event.winner" }],
    };
    const settlement = await settlements.settle(input);
    const retry = await settlements.settle(input);
    assert.equal(retry.settlementId, settlement.settlementId);
    assert.equal(settlement.participantCount, 3);
    const entries = await settlements.entries({ appId, settlementId: settlement.settlementId });
    assert.deepEqual(entries.map(x => x.rank), [1,1,3]);
    assert.deepEqual(entries.slice(0,2).map(x => x.rewardCode), ["event.winner","event.winner"]);
    assert.equal(entries[2]?.rewardCode, null);

    await assert.rejects(
      () => seasons.recordScore({ appId, appUserId: players[0]!, seasonCode: "winter", eventCode: "finale", points: "1", idempotencyKey: `late-score-0001-${suffix}` }),
      /finalized/,
    );
    const firstBatch = await settlements.distribute({ appId, settlementId: settlement.settlementId, batchSize: 1 });
    assert.equal(firstBatch.granted, 1);
    assert.equal(firstBatch.remaining, 1);
    const secondBatch = await settlements.distribute({ appId, settlementId: settlement.settlementId, batchSize: 1 });
    assert.equal(secondBatch.granted, 1);
    assert.equal(secondBatch.remaining, 0);
    const replay = await settlements.distribute({ appId, settlementId: settlement.settlementId, batchSize: 1 });
    assert.equal(replay.granted, 0);
    assert.equal(replay.remaining, 0);
    for (const player of players.slice(0,2)) {
      assert.equal((await wallet.balance({ appId, appUserId: player, currencyCode: "COIN" })).balanceMinor, "100");
    }
    await assert.rejects(
      () => pool.query("UPDATE social_game_event_settlements SET actor_id='forged' WHERE app_id=$1", [appId]),
      /immutable/,
    );
    await assert.rejects(
      () => pool.query("UPDATE social_game_event_settlement_entries SET rank=99 WHERE app_id=$1", [appId]),
      /only a pending settlement reward/,
    );
  } finally {
    try {
      await pool.query("ALTER TABLE social_game_event_settlement_entries DISABLE TRIGGER social_game_event_settlement_entry_guard");
      await pool.query("ALTER TABLE social_game_event_settlements DISABLE TRIGGER social_game_event_settlement_immutable");
      await pool.query("DELETE FROM social_game_event_settlement_entries WHERE app_id=$1", [appId]);
      await pool.query("DELETE FROM social_game_event_settlements WHERE app_id=$1", [appId]);
    } finally {
      await pool.query("ALTER TABLE social_game_event_settlement_entries ENABLE TRIGGER social_game_event_settlement_entry_guard");
      await pool.query("ALTER TABLE social_game_event_settlements ENABLE TRIGGER social_game_event_settlement_immutable");
    }
    await pool.query("ALTER TABLE social_game_event_operation_history DISABLE TRIGGER social_game_event_operation_history_immutable");
    await pool.query("DELETE FROM social_game_event_operation_history WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_game_event_participants WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_game_event_operations WHERE app_id=$1", [appId]);
    await pool.query("ALTER TABLE social_game_event_score_events DISABLE TRIGGER social_game_event_score_event_immutable");
    await pool.query("ALTER TABLE social_game_season_events DISABLE TRIGGER social_game_season_event_immutable");
    await pool.query("ALTER TABLE social_game_seasons DISABLE TRIGGER social_game_season_immutable");
    await pool.query("DELETE FROM social_game_event_score_events WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_game_event_player_scores WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_game_season_events WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_game_seasons WHERE app_id=$1", [appId]);
    await pool.query("ALTER TABLE social_game_event_operation_history ENABLE TRIGGER social_game_event_operation_history_immutable");
    await pool.query("ALTER TABLE social_game_event_score_events ENABLE TRIGGER social_game_event_score_event_immutable");
    await pool.query("ALTER TABLE social_game_season_events ENABLE TRIGGER social_game_season_event_immutable");
    await pool.query("ALTER TABLE social_game_seasons ENABLE TRIGGER social_game_season_immutable");

    await pool.query("ALTER TABLE social_game_reward_definitions DISABLE TRIGGER social_game_reward_definition_immutable");
    await pool.query("ALTER TABLE social_game_reward_grants DISABLE TRIGGER social_game_reward_grant_immutable");
    await pool.query("ALTER TABLE social_game_wallet_ledger DISABLE TRIGGER social_game_wallet_ledger_immutable");
    await pool.query("DELETE FROM social_game_reward_grants WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_game_wallet_ledger WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_game_reward_definitions WHERE app_id=$1", [appId]);
    await pool.query("ALTER TABLE social_game_reward_definitions ENABLE TRIGGER social_game_reward_definition_immutable");
    await pool.query("ALTER TABLE social_game_reward_grants ENABLE TRIGGER social_game_reward_grant_immutable");
    await pool.query("ALTER TABLE social_game_wallet_ledger ENABLE TRIGGER social_game_wallet_ledger_immutable");
    await pool.query("DELETE FROM social_game_wallet_accounts WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_game_wallet_currencies WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_app_accounts WHERE app_id=$1", [appId]);
    await pool.query("DELETE FROM social_apps WHERE app_id=$1", [appId]);
    await pool.end();
  }
});
