import type { AppId, AppUserId } from "../identity/identity.types.js";

export interface GameRewardDefinition {
  readonly appId: AppId;
  readonly rewardCode: string;
  readonly currencyCode: string;
  readonly amountMinor: string;
  readonly systemAccountKey: string;
  readonly description: string;
  readonly createdAt: Date;
}
export interface GameRewardGrant {
  readonly appId: AppId;
  readonly grantId: string;
  readonly rewardCode: string;
  readonly appUserId: AppUserId;
  readonly currencyCode: string;
  readonly amountMinor: string;
  readonly ledgerId: string;
  readonly idempotencyKey: string;
  readonly createdAt: Date;
}
export interface GameRewardRepository {
  register(input: Omit<GameRewardDefinition,"createdAt"> & { now: Date }): Promise<GameRewardDefinition>;
  get(input: { appId: AppId; rewardCode: string }): Promise<GameRewardDefinition>;
  getGrant(input: { appId: AppId; idempotencyKey: string }): Promise<GameRewardGrant | null>;
}
export class InvalidGameRewardInputError extends Error {
  readonly code = "INVALID_GAME_REWARD_INPUT";
  constructor(message = "Invalid game reward input.") { super(message); this.name = "InvalidGameRewardInputError"; }
}
export class GameRewardConflictError extends Error {
  readonly code = "GAME_REWARD_CONFLICT";
  constructor(message = "Game reward conflicts with existing state.") { super(message); this.name = "GameRewardConflictError"; }
}
