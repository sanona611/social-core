import { createHash, randomUUID } from "node:crypto";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { GameProgressionService } from "./game-progression.service.js";
import type { GameRewardService } from "./game-reward.service.js";
import type { GameRewardGrant } from "./game-reward.types.js";
import type { GameQuestRepository, GameQuestDefinition, GamePlayerQuest, GameQuestProgressEvent } from "./game-quest.types.js";
import { InvalidGameQuestInputError } from "./game-quest.types.js";

const CODE = /^[a-z][a-z0-9._-]{0,63}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const COUNT = /^[1-9][0-9]{0,37}$/;

export class GameQuestService {
  constructor(
    private readonly repo: GameQuestRepository,
    private readonly progression: GameProgressionService,
    private readonly rewards: GameRewardService,
    private readonly capabilities: AppCapabilityChecker,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async register(input: {
    appId: AppId; questCode: string; description: string;
    objectives: readonly { objectiveCode: string; description: string; targetCount: string }[];
    progressionTrackCode?: string; xpReward?: string; rewardCode?: string;
  }): Promise<GameQuestDefinition> {
    const hasTrack = input.progressionTrackCode !== undefined;
    const hasXp = input.xpReward !== undefined;
    if (!input.appId || !CODE.test(input.questCode) || typeof input.description !== "string"
      || !input.description.trim() || input.description.length > 160
      || !Array.isArray(input.objectives) || input.objectives.length < 1 || input.objectives.length > 50
      || hasTrack !== hasXp || (hasTrack && !CODE.test(input.progressionTrackCode!))
      || (hasXp && !COUNT.test(input.xpReward!))
      || (input.rewardCode !== undefined && !CODE.test(input.rewardCode))) {
      throw new InvalidGameQuestInputError();
    }
    const seen = new Set<string>();
    for (const [position, objective] of input.objectives.entries()) {
      if (!CODE.test(objective.objectiveCode) || seen.has(objective.objectiveCode)
        || typeof objective.description !== "string" || !objective.description.trim()
        || objective.description.length > 160 || !COUNT.test(objective.targetCount)) {
        throw new InvalidGameQuestInputError("Quest objectives must have unique codes, descriptions, and positive integer targets.");
      }
      seen.add(objective.objectiveCode);
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    if (hasTrack) await this.progression.getTrack({ appId: input.appId, trackCode: input.progressionTrackCode! });
    if (input.rewardCode) await this.rewards.get({ appId: input.appId, rewardCode: input.rewardCode });
    return this.repo.register({
      appId: input.appId, questCode: input.questCode, description: input.description.trim(),
      objectives: input.objectives.map((o, position) => ({ ...o, description: o.description.trim(), position })),
      progressionTrackCode: input.progressionTrackCode ?? null,
      xpReward: input.xpReward ?? null, rewardCode: input.rewardCode ?? null,
      now: this.clock(),
    });
  }

  async get(input: { appId: AppId; questCode: string }): Promise<GameQuestDefinition> {
    if (!input.appId || !CODE.test(input.questCode)) throw new InvalidGameQuestInputError();
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repo.get(input);
  }

  async start(input: { appId: AppId; appUserId: AppUserId; questCode: string; idempotencyKey: string }): Promise<GamePlayerQuest> {
    if (!input.appId || !input.appUserId || !CODE.test(input.questCode) || !KEY.test(input.idempotencyKey)) {
      throw new InvalidGameQuestInputError();
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    await this.repo.get({ appId: input.appId, questCode: input.questCode });
    const requestHash = this.hash({ appId: input.appId, appUserId: input.appUserId, questCode: input.questCode });
    return this.repo.start({ ...input, questId: randomUUID(), requestHash, now: this.clock() });
  }

  async recordProgress(input: {
    appId: AppId; appUserId: AppUserId; questCode: string; objectiveCode: string;
    amount: string; idempotencyKey: string;
  }): Promise<{ event: GameQuestProgressEvent; quest: GamePlayerQuest; reward: GameRewardGrant | null }> {
    if (!input.appId || !input.appUserId || !CODE.test(input.questCode)
      || !CODE.test(input.objectiveCode) || !COUNT.test(input.amount) || !KEY.test(input.idempotencyKey)) {
      throw new InvalidGameQuestInputError();
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    const definition = await this.repo.get({ appId: input.appId, questCode: input.questCode });
    if (!definition.objectives.some(o => o.objectiveCode === input.objectiveCode)) {
      throw new InvalidGameQuestInputError("Objective does not belong to this quest.");
    }
    const current = await this.repo.getProgress({ appId: input.appId, questCode: input.questCode, appUserId: input.appUserId });
    if (!current) throw new InvalidGameQuestInputError("Player has not started this quest.");
    const requestHash = this.hash({
      appId: input.appId, appUserId: input.appUserId, questId: current.questId,
      objectiveCode: input.objectiveCode, amount: input.amount,
    });
    const result = await this.repo.recordProgress({
      appId: input.appId, questId: current.questId, appUserId: input.appUserId,
      objectiveCode: input.objectiveCode, amount: input.amount,
      eventId: randomUUID(), idempotencyKey: input.idempotencyKey, requestHash, now: this.clock(),
    });
    let reward: GameRewardGrant | null = null;
    if (result.quest.status === "completed") {
      const completionKey = "quest:" + this.hash({ appId: input.appId, questId: result.quest.questId });
      if (definition.progressionTrackCode && definition.xpReward) {
        await this.progression.award({
          appId: input.appId, trackCode: definition.progressionTrackCode, appUserId: input.appUserId,
          amountXp: definition.xpReward, idempotencyKey: completionKey + ":xp",
          metadata: { questCode: definition.questCode, questId: result.quest.questId },
        });
      }
      if (definition.rewardCode) {
        reward = (await this.rewards.grant({
          appId: input.appId, appUserId: input.appUserId, rewardCode: definition.rewardCode,
          idempotencyKey: completionKey + ":reward",
          metadata: { questCode: definition.questCode, questId: result.quest.questId },
        })).grant;
      }
    }
    return { ...result, reward };
  }

  async getProgress(input: { appId: AppId; questCode: string; appUserId: AppUserId }): Promise<GamePlayerQuest | null> {
    if (!input.appId || !input.appUserId || !CODE.test(input.questCode)) throw new InvalidGameQuestInputError();
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repo.getProgress(input);
  }

  private hash(value: unknown): string {
    return createHash("sha256").update(JSON.stringify(value)).digest("hex");
  }
  private clock(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new TypeError("Quest clock must return a valid Date.");
    return new Date(value);
  }
}
