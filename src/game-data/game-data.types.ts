import type { AppId, AppUserId } from "../identity/identity.types.js";

export type GameDataValue = null | boolean | number | string | GameDataValue[] | { [key: string]: GameDataValue };
export type PlayerGameDataDocument = Readonly<Record<string, GameDataValue>>;

export interface PlayerGameData {
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly data: PlayerGameDataDocument;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface PlayerGameDataRepository {
  findPlayerData(input: { readonly appId: AppId; readonly appUserId: AppUserId }): Promise<PlayerGameData | null>;
  mergePlayerData(input: {
    readonly appId: AppId;
    readonly appUserId: AppUserId;
    readonly patch: PlayerGameDataDocument;
    readonly now: Date;
  }): Promise<PlayerGameData>;
}

export class InvalidGameDataInputError extends Error {
  readonly code = "INVALID_GAME_DATA_INPUT";
  constructor(message: string) { super(message); this.name = "InvalidGameDataInputError"; }
}
