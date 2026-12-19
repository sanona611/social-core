import type { AppId, AppUserId } from "../identity/identity.types.js";

export type GameEventOperationalStatus = "enabled" | "disabled" | "cancelled";
export interface GameEventOperations {
  readonly appId: AppId; readonly seasonCode: string; readonly eventCode: string;
  readonly enabled: boolean; readonly cancelledAt: Date | null; readonly cancellationReason: string | null;
  readonly capacity: number | null; readonly participantCount: number;
  readonly maxParticipationsPerPlayer: number; readonly updatedAt: Date;
}
export interface GameEventParticipation {
  readonly appId: AppId; readonly seasonCode: string; readonly eventCode: string;
  readonly appUserId: AppUserId; readonly joinedAt: Date; readonly leftAt: Date | null;
}
export interface GameEventOperationRecord {
  readonly operationId: string; readonly appId: AppId; readonly seasonCode: string; readonly eventCode: string;
  readonly actorId: string; readonly action: string; readonly details: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
}
export interface GameLiveOperationsRepository {
  getOperations(x:{appId:AppId;seasonCode:string;eventCode:string}):Promise<GameEventOperations>;
  setEnabled(x:{appId:AppId;seasonCode:string;eventCode:string;actorId:string;enabled:boolean;now:Date}):Promise<GameEventOperations>;
  cancel(x:{appId:AppId;seasonCode:string;eventCode:string;actorId:string;reason:string;now:Date}):Promise<GameEventOperations>;
  setLimits(x:{appId:AppId;seasonCode:string;eventCode:string;actorId:string;capacity:number|null;maxParticipationsPerPlayer:number;now:Date}):Promise<GameEventOperations>;
  join(x:{appId:AppId;seasonCode:string;eventCode:string;appUserId:AppUserId;now:Date}):Promise<GameEventParticipation>;
  leave(x:{appId:AppId;seasonCode:string;eventCode:string;appUserId:AppUserId;now:Date}):Promise<boolean>;
  listParticipants(x:{appId:AppId;seasonCode:string;eventCode:string;limit:number}):Promise<readonly GameEventParticipation[]>;
  history(x:{appId:AppId;seasonCode:string;eventCode:string;before?:Date|null;limit:number}):Promise<readonly GameEventOperationRecord[]>;
}
export class InvalidGameLiveOperationsInputError extends Error {
 readonly code="INVALID_GAME_LIVE_OPERATIONS_INPUT";
 constructor(message="Invalid game live-operations input."){super(message);this.name="InvalidGameLiveOperationsInputError";}
}
export class GameLiveOperationsConflictError extends Error {
 readonly code="GAME_LIVE_OPERATIONS_CONFLICT";
 constructor(message="Game event operation conflicts with current state."){super(message);this.name="GameLiveOperationsConflictError";}
}
