import test from "node:test";
import assert from "node:assert/strict";
import { GameRewardService } from "../src/game-data/game-reward.service.js";
import type { GameRewardRepository, GameRewardDefinition, GameRewardGrant } from "../src/game-data/game-reward.types.js";
import type { GameWalletService } from "../src/game-data/game-wallet.service.js";
import type { GameWalletLedgerEntry } from "../src/game-data/game-wallet.types.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const appId = "reward-test" as AppId;
const player = "reward-player" as AppUserId;
const caps: AppCapabilityChecker = { async assertEnabled() {}, async isEnabled() { return true; } };

class MemoryRewards implements GameRewardRepository {
  definition: GameRewardDefinition | null = null;
  grants = new Map<string, GameRewardGrant>();
  async register(x: Omit<GameRewardDefinition,"createdAt"> & { now: Date }): Promise<GameRewardDefinition> {
    if (this.definition) throw new Error("duplicate reward");
    this.definition = { ...x, createdAt: x.now }; return this.definition;
  }
  async get(x: { appId: AppId; rewardCode: string }): Promise<GameRewardDefinition> {
    if (!this.definition || this.definition.appId !== x.appId || this.definition.rewardCode !== x.rewardCode) throw new Error("missing");
    return this.definition;
  }
  async getGrant(x: { appId: AppId; idempotencyKey: string }): Promise<GameRewardGrant | null> {
    return this.grants.get(x.appId + ":" + x.idempotencyKey) ?? null;
  }
}

test("trusted reward grants use registered amount and wallet idempotency", async () => {
  const repo = new MemoryRewards();
  const ledger: GameWalletLedgerEntry = {
    ledgerId: "ledger-1", appId, currencyCode: "COIN", operation: "credit",
    sourceAccountId: "treasury", destinationAccountId: "player", amountMinor: "250",
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };
  const wallet = {
    creditReward: async (x: { appId: AppId; appUserId: AppUserId; currencyCode: string; amountMinor: string; idempotencyKey: string; systemAccountKey: string; metadata?: Readonly<Record<string, unknown>> }) => {
      assert.equal(x.amountMinor, "250");
      assert.equal(x.systemAccountKey, "rewards");
      const grant: GameRewardGrant = {
        appId, grantId: ledger.ledgerId, rewardCode: "daily.login", appUserId: player,
        currencyCode: "COIN", amountMinor: "250", ledgerId: ledger.ledgerId,
        idempotencyKey: x.idempotencyKey, createdAt: ledger.createdAt,
      };
      repo.grants.set(appId + ":" + x.idempotencyKey, grant);
      return ledger;
    },
  } as unknown as GameWalletService;
  const service = new GameRewardService(repo, wallet, caps, () => new Date("2026-01-01T00:00:00Z"));
  await service.register({
    appId, rewardCode: "daily.login", currencyCode: "COIN", amountMinor: "250",
    systemAccountKey: "rewards", description: "Daily login",
  });
  const result = await service.grant({ appId, appUserId: player, rewardCode: "daily.login", idempotencyKey: "daily-login-player-001" });
  assert.equal(result.ledger.ledgerId, "ledger-1");
  assert.equal(result.grant.amountMinor, "250");
  assert.equal(result.grant.rewardCode, "daily.login");
});

test("reward definitions and grant requests reject invalid or caller-controlled reward values", async () => {
  const repo = new MemoryRewards();
  const service = new GameRewardService(repo, {} as GameWalletService, caps);
  await assert.rejects(() => service.register({
    appId, rewardCode: "Daily Login", currencyCode: "COIN", amountMinor: "1",
    systemAccountKey: "rewards", description: "Daily",
  }));
  await assert.rejects(() => service.register({
    appId, rewardCode: "daily.login", currencyCode: "COIN", amountMinor: "0",
    systemAccountKey: "rewards", description: "Daily",
  }));
  await assert.rejects(() => service.grant({
    appId, appUserId: player, rewardCode: "daily.login", idempotencyKey: "reward-request-001",
    metadata: { _rewardCode: "forged" },
  }));
  await assert.rejects(() => service.grant({
    appId, appUserId: player, rewardCode: "daily.login", idempotencyKey: "short",
  }));
});
