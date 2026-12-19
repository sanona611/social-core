import type { AppId, AppUserId } from "../identity/identity.types.js";

export interface GameEventSettlementTier {
  readonly fromRank: number;
  readonly toRank: number;
  readonly rewardCode: string;
}
export interface GameEventSettlement {
  readonly appId: AppId;
  readonly settlementId: string;
  readonly seasonCode: string;
  readonly eventCode: string;
  readonly actorId: string;
  readonly participantCount: number;
  readonly requestHash: string;
  readonly createdAt: Date;
}
export interface GameEventSettlementEntry {
  readonly appId: AppId;
  readonly settlementId: string;
  readonly appUserId: AppUserId;
  readonly rank: number;
  readonly score: string;
  readonly rewardCode: string | null;
  readonly grantId: string | null;
  readonly ledgerId: string | null;
}
export interface GameEventSettlementRepository {
  create(input: {
    appId: AppId; settlementId: string; seasonCode: string; eventCode: string;
    actorId: string; tiers: readonly GameEventSettlementTier[]; requestHash: string; now: Date;
  }): Promise<GameEventSettlement>;
  get(input: { appId: AppId; settlementId: string }): Promise<GameEventSettlement>;
  listEntries(input: { appId: AppId; settlementId: string; limit: number }): Promise<readonly GameEventSettlementEntry[]>;
  listPending(input: { appId: AppId; settlementId: string; limit: number }): Promise<readonly GameEventSettlementEntry[]>;
  countPending(input: { appId: AppId; settlementId: string }): Promise<number>;
  markGranted(input: { appId: AppId; settlementId: string; appUserId: AppUserId; grantId: string; ledgerId: string }): Promise<void>;
}
export class InvalidGameEventSettlementInputError extends Error {
  readonly code = "INVALID_GAME_EVENT_SETTLEMENT_INPUT";
  constructor(message = "Invalid game event settlement input.") { super(message); this.name = "InvalidGameEventSettlementInputError"; }
}
export class GameEventSettlementConflictError extends Error {
  readonly code = "GAME_EVENT_SETTLEMENT_CONFLICT";
  constructor(message = "Game event settlement conflicts with existing state.") { super(message); this.name = "GameEventSettlementConflictError"; }
}
