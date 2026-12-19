import { createHash, randomUUID } from "node:crypto";
import type { AppId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { GameRewardService } from "./game-reward.service.js";
import type { GameEventSettlementRepository, GameEventSettlement, GameEventSettlementTier } from "./game-event-settlement.types.js";
import { InvalidGameEventSettlementInputError } from "./game-event-settlement.types.js";

const CODE = /^[a-z][a-z0-9._-]{0,63}$/;
const ACTOR = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function validDate(value: Date): boolean { return value instanceof Date && Number.isFinite(value.getTime()); }

/** Trusted-host event settlement and idempotent leaderboard reward distribution. */
export class GameEventSettlementService {
  constructor(
    private readonly repo: GameEventSettlementRepository,
    private readonly rewards: GameRewardService,
    private readonly capabilities: AppCapabilityChecker,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async settle(input: {
    appId: AppId; seasonCode: string; eventCode: string; actorId: string;
    tiers: readonly GameEventSettlementTier[];
  }): Promise<GameEventSettlement> {
    if (!input.appId || !CODE.test(input.seasonCode) || !CODE.test(input.eventCode)
      || !ACTOR.test(input.actorId) || !Array.isArray(input.tiers) || input.tiers.length > 100) {
      throw new InvalidGameEventSettlementInputError();
    }
    const tiers = input.tiers.map(t => ({ fromRank: t.fromRank, toRank: t.toRank, rewardCode: t.rewardCode }));
    for (const tier of tiers) {
      if (!Number.isInteger(tier.fromRank) || !Number.isInteger(tier.toRank)
        || tier.fromRank < 1 || tier.toRank < tier.fromRank || tier.toRank > 10000
        || !CODE.test(tier.rewardCode)) throw new InvalidGameEventSettlementInputError("Reward tiers require valid inclusive rank ranges and reward codes.");
    }
    const sorted = [...tiers].sort((a,b) => a.fromRank-b.fromRank || a.toRank-b.toRank);
    for (let i=1;i<sorted.length;i++) if (sorted[i]!.fromRank <= sorted[i-1]!.toRank) {
      throw new InvalidGameEventSettlementInputError("Reward tier rank ranges must not overlap.");
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    for (const code of new Set(tiers.map(t => t.rewardCode))) await this.rewards.get({ appId: input.appId, rewardCode: code });
    const requestHash = createHash("sha256").update(JSON.stringify({
      appId: input.appId, seasonCode: input.seasonCode, eventCode: input.eventCode,
      actorId: input.actorId, tiers: sorted,
    })).digest("hex");
    return this.repo.create({
      appId: input.appId, settlementId: randomUUID(), seasonCode: input.seasonCode,
      eventCode: input.eventCode, actorId: input.actorId, tiers: sorted,
      requestHash, now: this.clock(),
    });
  }

  async get(input: { appId: AppId; settlementId: string }): Promise<GameEventSettlement> {
    if (!input.appId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.settlementId)) {
      throw new InvalidGameEventSettlementInputError();
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repo.get(input);
  }

  async entries(input: { appId: AppId; settlementId: string; limit?: number }) {
    if (!input.appId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.settlementId)) throw new InvalidGameEventSettlementInputError();
    const limit = input.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10000) throw new InvalidGameEventSettlementInputError("Settlement entry limit must be between 1 and 10000.");
    await this.capabilities.assertEnabled(input.appId, "gameData");
    await this.repo.get({ appId: input.appId, settlementId: input.settlementId });
    return this.repo.listEntries({ appId: input.appId, settlementId: input.settlementId, limit });
  }

  async distribute(input: { appId: AppId; settlementId: string; batchSize?: number }): Promise<{ readonly granted: number; readonly remaining: number }> {
    if (!input.appId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.settlementId)) {
      throw new InvalidGameEventSettlementInputError();
    }
    const batchSize = input.batchSize ?? 100;
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) throw new InvalidGameEventSettlementInputError("Batch size must be between 1 and 500.");
    await this.capabilities.assertEnabled(input.appId, "gameData");
    await this.repo.get({ appId: input.appId, settlementId: input.settlementId });
    const pending = await this.repo.listPending({ appId: input.appId, settlementId: input.settlementId, limit: batchSize });
    let granted = 0;
    for (const entry of pending) {
      if (!entry.rewardCode) continue;
      const key = "event-settlement:" + createHash("sha256").update(input.settlementId + ":" + entry.appUserId).digest("hex");
      const result = await this.rewards.grant({
        appId: input.appId, appUserId: entry.appUserId, rewardCode: entry.rewardCode,
        idempotencyKey: key, metadata: { settlementId: input.settlementId, eventRank: entry.rank },
      });
      await this.repo.markGranted({
        appId: input.appId, settlementId: input.settlementId, appUserId: entry.appUserId,
        grantId: result.grant.grantId, ledgerId: result.ledger.ledgerId,
      });
      granted++;
    }
    const remaining = await this.repo.countPending({ appId: input.appId, settlementId: input.settlementId });
    return { granted, remaining };
  }

  private clock(): Date {
    const value = this.now();
    if (!validDate(value)) throw new TypeError("Event settlement clock must return a valid Date.");
    return new Date(value);
  }
}
