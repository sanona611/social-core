import type { AppId, AppUserId } from "../identity/identity.types.js";

export type GameSeasonStatus = "scheduled" | "active" | "completed";
export interface GameSeason {
  readonly appId: AppId;
  readonly seasonCode: string;
  readonly title: string;
  readonly timezone: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly status: GameSeasonStatus;
  readonly createdAt: Date;
}
export interface GameSeasonEvent {
  readonly appId: AppId;
  readonly eventId: string;
  readonly seasonCode: string;
  readonly eventCode: string;
  readonly title: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly status: GameSeasonStatus;
  readonly createdAt: Date;
}
export interface GameEventScore {
  readonly appId: AppId;
  readonly eventId: string;
  readonly eventCode: string;
  readonly seasonCode: string;
  readonly appUserId: AppUserId;
  readonly score: string;
  readonly updatedAt: Date;
}
export interface GameEventScoreEvent {
  readonly appId: AppId;
  readonly scoreEventId: string;
  readonly eventId: string;
  readonly eventCode: string;
  readonly seasonCode: string;
  readonly appUserId: AppUserId;
  readonly points: string;
  readonly idempotencyKey: string;
  readonly createdAt: Date;
}
export interface GameLeaderboardEntry {
  readonly appUserId: AppUserId;
  readonly score: string;
  readonly rank: number;
}
export interface GameSeasonsEventsRepository {
  registerSeason(input: {appId:AppId;seasonCode:string;title:string;timezone:string;startsAt:Date;endsAt:Date;createdAt:Date}):Promise<GameSeason>;
  getSeason(input:{appId:AppId;seasonCode:string;now:Date}):Promise<GameSeason>;
  registerEvent(input:{appId:AppId;eventId:string;seasonCode:string;eventCode:string;title:string;startsAt:Date;endsAt:Date;createdAt:Date}):Promise<GameSeasonEvent>;
  getEvent(input:{appId:AppId;seasonCode:string;eventCode:string;now:Date}):Promise<GameSeasonEvent>;
  recordScore(input:{appId:AppId;eventId:string;appUserId:AppUserId;scoreEventId:string;points:string;idempotencyKey:string;requestHash:string;now:Date}):Promise<{event:GameEventScoreEvent;score:GameEventScore}>;
  getEventLeaderboard(input:{appId:AppId;eventId:string;limit:number}):Promise<readonly GameLeaderboardEntry[]>;
  getSeasonLeaderboard(input:{appId:AppId;seasonCode:string;limit:number}):Promise<readonly GameLeaderboardEntry[]>;
}
export class InvalidGameSeasonEventInputError extends Error {
  readonly code="INVALID_GAME_SEASON_EVENT_INPUT";
  constructor(message="Invalid game season or event input."){super(message);this.name="InvalidGameSeasonEventInputError";}
}
export class GameSeasonEventConflictError extends Error {
  readonly code="GAME_SEASON_EVENT_CONFLICT";
  constructor(message="Game season or event conflicts with existing state."){super(message);this.name="GameSeasonEventConflictError";}
}
