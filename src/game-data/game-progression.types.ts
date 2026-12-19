import type { AppId, AppUserId } from "../identity/identity.types.js";

export interface GameProgressionTrack {
  readonly appId: AppId;
  readonly trackCode: string;
  /** Cumulative XP required for each level; index 0 is level 1 and must be 0. */
  readonly levelThresholds: readonly string[];
  readonly description: string;
  readonly createdAt: Date;
}
export interface GamePlayerProgress {
  readonly appId: AppId;
  readonly trackCode: string;
  readonly appUserId: AppUserId;
  readonly totalXp: string;
  readonly level: number;
  readonly xpIntoLevel: string;
  readonly xpToNextLevel: string | null;
  readonly updatedAt: Date;
}
export interface GameProgressionEvent {
  readonly appId: AppId;
  readonly eventId: string;
  readonly trackCode: string;
  readonly appUserId: AppUserId;
  readonly amountXp: string;
  readonly idempotencyKey: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
}
export interface GameProgressionRepository {
  registerTrack(input: Omit<GameProgressionTrack,"createdAt"> & { now: Date }): Promise<GameProgressionTrack>;
  getTrack(input: { appId: AppId; trackCode: string }): Promise<GameProgressionTrack>;
  award(input: { appId: AppId; trackCode: string; appUserId: AppUserId; amountXp: string; idempotencyKey: string; requestHash: string; metadata: Readonly<Record<string,unknown>>; eventId: string; now: Date }): Promise<GameProgressionEvent>;
  getProgress(input: { appId: AppId; trackCode: string; appUserId: AppUserId }): Promise<GamePlayerProgress>;
  history(input: { appId: AppId; trackCode: string; appUserId: AppUserId; limit: number }): Promise<readonly GameProgressionEvent[]>;
}
export class InvalidGameProgressionInputError extends Error {
  readonly code = "INVALID_GAME_PROGRESSION_INPUT";
  constructor(message = "Invalid game progression input.") { super(message); this.name = "InvalidGameProgressionInputError"; }
}
export class GameProgressionConflictError extends Error {
  readonly code = "GAME_PROGRESSION_CONFLICT";
  constructor(message = "Game progression conflicts with existing state.") { super(message); this.name = "GameProgressionConflictError"; }
}
