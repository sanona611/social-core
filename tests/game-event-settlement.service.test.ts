import test from "node:test";
import assert from "node:assert/strict";
import { GameEventSettlementService } from "../src/game-data/game-event-settlement.service.js";
import type { GameEventSettlementRepository, GameEventSettlement, GameEventSettlementEntry } from "../src/game-data/game-event-settlement.types.js";
import type { GameRewardService } from "../src/game-data/game-reward.service.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const appId = "event-settlement-unit" as AppId;
const player = "settlement-player" as AppUserId;
const caps: AppCapabilityChecker = { async assertEnabled() {}, async isEnabled() { return true; } };
const now = new Date("2026-01-21T00:00:00.000Z");
const settlement: GameEventSettlement = {
  appId, settlementId: "11111111-1111-4111-8111-111111111111",
  seasonCode: "winter", eventCode: "finale", actorId: "operator-1",
  participantCount: 1, requestHash: "a".repeat(64), createdAt: now,
};
class MemoryRepo implements GameEventSettlementRepository {
  created: Parameters<GameEventSettlementRepository["create"]>[0] | null = null;
  pending: GameEventSettlementEntry[] = [{
    appId, settlementId: settlement.settlementId, appUserId: player,
    rank: 1, score: "100", rewardCode: "event.winner", grantId: null, ledgerId: null,
  }];
  async create(x: Parameters<GameEventSettlementRepository["create"]>[0]): Promise<GameEventSettlement> {
    this.created = x; return settlement;
  }
  async get(): Promise<GameEventSettlement> { return settlement; }
  async listEntries(): Promise<readonly GameEventSettlementEntry[]> { return this.pending; }
  async listPending(): Promise<readonly GameEventSettlementEntry[]> { return this.pending; }
  async countPending(): Promise<number> { return this.pending.length; }
  async markGranted(x: { appId: AppId; settlementId: string; appUserId: AppUserId; grantId: string; ledgerId: string }): Promise<void> {
    this.pending = this.pending.filter(e => e.appUserId !== x.appUserId);
  }
}

test("settlement validates non-overlapping rank tiers and hashes a stable policy", async () => {
  const repo = new MemoryRepo();
  const rewards = { async get({ rewardCode }: { rewardCode: string }) { return { rewardCode }; } } as unknown as GameRewardService;
  const service = new GameEventSettlementService(repo, rewards, caps, () => now);
  await assert.rejects(() => service.settle({
    appId, seasonCode: "winter", eventCode: "finale", actorId: "operator-1",
    tiers: [{ fromRank: 1, toRank: 3, rewardCode: "event.winner" }, { fromRank: 3, toRank: 4, rewardCode: "event.runner" }],
  }), /must not overlap/);
  const result = await service.settle({
    appId, seasonCode: "winter", eventCode: "finale", actorId: "operator-1",
    tiers: [{ fromRank: 2, toRank: 3, rewardCode: "event.runner" }, { fromRank: 1, toRank: 1, rewardCode: "event.winner" }],
  });
  assert.equal(result.settlementId, settlement.settlementId);
  assert.deepEqual(repo.created?.tiers, [
    { fromRank: 1, toRank: 1, rewardCode: "event.winner" },
    { fromRank: 2, toRank: 3, rewardCode: "event.runner" },
  ]);
  assert.equal(repo.created?.requestHash.length, 64);
});

test("reward distribution is batched and resumes safely after completion", async () => {
  const repo = new MemoryRepo();
  let grantCalls = 0;
  const rewards = {
    async grant(input: { appId: AppId; appUserId: AppUserId; rewardCode: string; idempotencyKey: string }) {
      grantCalls++;
      assert.equal(input.rewardCode, "event.winner");
      assert.match(input.idempotencyKey, /^event-settlement:[0-9a-f]{64}$/);
      return {
        grant: { grantId: "grant-1" },
        ledger: { ledgerId: "ledger-1" },
      };
    },
  } as unknown as GameRewardService;
  const service = new GameEventSettlementService(repo, rewards, caps, () => now);
  const first = await service.distribute({ appId, settlementId: settlement.settlementId, batchSize: 1 });
  assert.deepEqual(first, { granted: 1, remaining: 0 });
  const second = await service.distribute({ appId, settlementId: settlement.settlementId, batchSize: 1 });
  assert.deepEqual(second, { granted: 0, remaining: 0 });
  assert.equal(grantCalls, 1);
});
