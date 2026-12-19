import type { AppId, AppUserId } from "../identity/identity.types.js";

export interface GameAchievementDefinition {
  readonly appId: AppId;
  readonly achievementCode: string;
  readonly description: string;
  readonly progressionTrackCode: string | null;
  readonly minimumTotalXp: string | null;
  readonly rewardCode: string | null;
  readonly createdAt: Date;
}
export interface GameAchievementUnlock {
  readonly appId: AppId;
  readonly unlockId: string;
  readonly achievementCode: string;
  readonly appUserId: AppUserId;
  readonly idempotencyKey: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
}
export interface GameAchievementRepository {
  register(input: Omit<GameAchievementDefinition, "createdAt"> & { now: Date }): Promise<GameAchievementDefinition>;
  get(input: { appId: AppId; achievementCode: string }): Promise<GameAchievementDefinition>;
  unlock(input: {
    appId: AppId; achievementCode: string; appUserId: AppUserId;
    idempotencyKey: string; requestHash: string; metadata: Readonly<Record<string, unknown>>;
    unlockId: string; now: Date;
  }): Promise<GameAchievementUnlock>;
  getUnlock(input: { appId: AppId; achievementCode: string; appUserId: AppUserId }): Promise<GameAchievementUnlock | null>;
}
export class InvalidGameAchievementInputError extends Error {
  readonly code = "INVALID_GAME_ACHIEVEMENT_INPUT";
  constructor(message = "Invalid game achievement input.") { super(message); this.name = "InvalidGameAchievementInputError"; }
}
export class GameAchievementConflictError extends Error {
  readonly code = "GAME_ACHIEVEMENT_CONFLICT";
  constructor(message = "Game achievement conflicts with existing state.") { super(message); this.name = "GameAchievementConflictError"; }
}
