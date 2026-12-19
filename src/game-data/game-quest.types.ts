import type { AppId, AppUserId } from "../identity/identity.types.js";

export interface GameQuestObjective {
  readonly objectiveCode: string;
  readonly description: string;
  readonly targetCount: string;
  readonly position: number;
}
export interface GameQuestDefinition {
  readonly appId: AppId;
  readonly questCode: string;
  readonly description: string;
  readonly objectives: readonly GameQuestObjective[];
  readonly progressionTrackCode: string | null;
  readonly xpReward: string | null;
  readonly rewardCode: string | null;
  readonly createdAt: Date;
}
export interface GameQuestObjectiveProgress extends GameQuestObjective {
  readonly progressCount: string;
  readonly completed: boolean;
}
export interface GamePlayerQuest {
  readonly appId: AppId;
  readonly questId: string;
  readonly questCode: string;
  readonly appUserId: AppUserId;
  readonly status: "active" | "completed";
  readonly startedAt: Date;
  readonly completedAt: Date | null;
  readonly objectives: readonly GameQuestObjectiveProgress[];
}
export interface GameQuestProgressEvent {
  readonly appId: AppId;
  readonly eventId: string;
  readonly questId: string;
  readonly questCode: string;
  readonly appUserId: AppUserId;
  readonly objectiveCode: string;
  readonly amount: string;
  readonly idempotencyKey: string;
  readonly createdAt: Date;
}
export interface GameQuestRepository {
  register(input: Omit<GameQuestDefinition,"createdAt"> & { now: Date }): Promise<GameQuestDefinition>;
  get(input: { appId: AppId; questCode: string }): Promise<GameQuestDefinition>;
  start(input: { appId: AppId; questCode: string; appUserId: AppUserId; questId: string; idempotencyKey: string; requestHash: string; now: Date }): Promise<GamePlayerQuest>;
  recordProgress(input: { appId: AppId; questId: string; appUserId: AppUserId; objectiveCode: string; amount: string; eventId: string; idempotencyKey: string; requestHash: string; now: Date }): Promise<{ event: GameQuestProgressEvent; quest: GamePlayerQuest }>;
  getProgress(input: { appId: AppId; questCode: string; appUserId: AppUserId }): Promise<GamePlayerQuest | null>;
}
export class InvalidGameQuestInputError extends Error {
  readonly code = "INVALID_GAME_QUEST_INPUT";
  constructor(message = "Invalid game quest input.") { super(message); this.name = "InvalidGameQuestInputError"; }
}
export class GameQuestConflictError extends Error {
  readonly code = "GAME_QUEST_CONFLICT";
  constructor(message = "Game quest conflicts with existing state.") { super(message); this.name = "GameQuestConflictError"; }
}
