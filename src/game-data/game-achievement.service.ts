import { createHash, randomUUID } from "node:crypto";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { GameProgressionService } from "./game-progression.service.js";
import type { GameRewardService } from "./game-reward.service.js";
import type { GameRewardGrant } from "./game-reward.types.js";
import type { GameAchievementRepository, GameAchievementDefinition, GameAchievementUnlock } from "./game-achievement.types.js";
import { InvalidGameAchievementInputError } from "./game-achievement.types.js";

const CODE = /^[a-z][a-z0-9._-]{0,63}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
function validMetadata(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  try {
    const encoded = JSON.stringify(value);
    return typeof encoded === "string" && Buffer.byteLength(encoded) <= 3000
      && !Object.prototype.hasOwnProperty.call(value, "_rewardCode");
  } catch { return false; }
}

/** Trusted-host achievement registration and unlocks. Never expose this service to clients. */
export class GameAchievementService {
  constructor(
    private readonly repo: GameAchievementRepository,
    private readonly progression: GameProgressionService,
    private readonly rewards: GameRewardService,
    private readonly capabilities: AppCapabilityChecker,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async register(input: {
    appId: AppId; achievementCode: string; description: string;
    progressionTrackCode?: string; minimumTotalXp?: string; rewardCode?: string;
  }): Promise<GameAchievementDefinition> {
    const hasTrack = input.progressionTrackCode !== undefined;
    const hasXp = input.minimumTotalXp !== undefined;
    if (!input.appId || !CODE.test(input.achievementCode)
      || typeof input.description !== "string" || !input.description.trim() || input.description.length > 160
      || hasTrack !== hasXp
      || (hasTrack && !CODE.test(input.progressionTrackCode!))
      || (hasXp && !/^(0|[1-9][0-9]{0,37})$/.test(input.minimumTotalXp!))
      || (input.rewardCode !== undefined && !CODE.test(input.rewardCode))) {
      throw new InvalidGameAchievementInputError();
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    if (hasTrack) await this.progression.getTrack({ appId: input.appId, trackCode: input.progressionTrackCode! });
    if (input.rewardCode) await this.rewards.get({ appId: input.appId, rewardCode: input.rewardCode });
    return this.repo.register({
      appId: input.appId, achievementCode: input.achievementCode, description: input.description.trim(),
      progressionTrackCode: input.progressionTrackCode ?? null,
      minimumTotalXp: input.minimumTotalXp ?? null, rewardCode: input.rewardCode ?? null,
      now: this.clock(),
    });
  }

  async get(input: { appId: AppId; achievementCode: string }): Promise<GameAchievementDefinition> {
    if (!input.appId || !CODE.test(input.achievementCode)) throw new InvalidGameAchievementInputError();
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repo.get(input);
  }

  async unlock(input: {
    appId: AppId; appUserId: AppUserId; achievementCode: string;
    idempotencyKey: string; metadata?: Readonly<Record<string, unknown>>;
  }): Promise<{ readonly achievement: GameAchievementDefinition; readonly unlock: GameAchievementUnlock; readonly reward: GameRewardGrant | null }> {
    if (!input.appId || !input.appUserId || !CODE.test(input.achievementCode)
      || !KEY.test(input.idempotencyKey) || !validMetadata(input.metadata ?? {})) {
      throw new InvalidGameAchievementInputError();
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    const achievement = await this.repo.get({ appId: input.appId, achievementCode: input.achievementCode });
    if (achievement.progressionTrackCode && achievement.minimumTotalXp !== null) {
      const progress = await this.progression.getProgress({
        appId: input.appId, trackCode: achievement.progressionTrackCode, appUserId: input.appUserId,
      });
      if (BigInt(progress.totalXp) < BigInt(achievement.minimumTotalXp)) {
        throw new InvalidGameAchievementInputError("Achievement progression requirement has not been met.");
      }
    }
    const metadata = input.metadata ?? {};
    const requestHash = createHash("sha256").update(JSON.stringify({
      appId: input.appId, achievementCode: input.achievementCode,
      appUserId: input.appUserId, metadata,
    })).digest("hex");
    const unlock = await this.repo.unlock({
      appId: input.appId, achievementCode: input.achievementCode, appUserId: input.appUserId,
      idempotencyKey: input.idempotencyKey, requestHash, metadata,
      unlockId: randomUUID(), now: this.clock(),
    });
    let reward: GameRewardGrant | null = null;
    if (achievement.rewardCode) {
      const rewardKey = "achievement:" + createHash("sha256")
        .update(input.appId + ":" + input.achievementCode + ":" + input.appUserId + ":" + input.idempotencyKey)
        .digest("hex");
      reward = (await this.rewards.grant({
        appId: input.appId, appUserId: input.appUserId,
        rewardCode: achievement.rewardCode, idempotencyKey: rewardKey,
        metadata: { achievementCode: achievement.achievementCode, achievementUnlockId: unlock.unlockId },
      })).grant;
    }
    return { achievement, unlock, reward };
  }

  async getUnlock(input: { appId: AppId; achievementCode: string; appUserId: AppUserId }): Promise<GameAchievementUnlock | null> {
    if (!input.appId || !input.appUserId || !CODE.test(input.achievementCode)) throw new InvalidGameAchievementInputError();
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repo.getUnlock(input);
  }

  private clock(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new TypeError("Achievement clock must return a valid Date.");
    return new Date(value);
  }
}
