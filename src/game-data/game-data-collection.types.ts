import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { GameDataSchema } from "./game-data-schema.types.js";

export interface GameDataCollectionDocument {
  readonly appId: AppId;
  readonly appUserId: AppUserId;
  readonly collection: string;
  readonly documentId: string;
  readonly schemaVersion: number;
  readonly data: Readonly<Record<string, unknown>>;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface GameDataCollectionQueryIndex {
  readonly appId: AppId;
  readonly collection: string;
  readonly schemaVersion: number;
  readonly field: string;
  readonly createdAt: Date;
}

export interface GameDataCollectionRepository {
  getDocument(input: { appId: AppId; appUserId: AppUserId; collection: string; documentId: string }): Promise<GameDataCollectionDocument | null>;
  putDocument(input: { appId: AppId; appUserId: AppUserId; collection: string; documentId: string; schemaVersion: number; data: Readonly<Record<string, unknown>>; expectedVersion: number; now: Date }): Promise<GameDataCollectionDocument | null>;
  listDocuments(input: { appId: AppId; appUserId: AppUserId; collection: string; afterId: string | null; limit: number }): Promise<readonly GameDataCollectionDocument[]>;
  createQueryIndex(input: { appId: AppId; collection: string; schemaVersion: number; field: string; now: Date }): Promise<GameDataCollectionQueryIndex>;
  hasQueryIndex(input: { appId: AppId; collection: string; schemaVersion: number; field: string }): Promise<boolean>;
  queryDocuments(input: { appId: AppId; appUserId: AppUserId; collection: string; schemaVersion: number; field: string; equals: string | number | boolean; afterId: string | null; limit: number }): Promise<readonly GameDataCollectionDocument[]>;
}

export class GameDataCollectionConflictError extends Error {
  readonly code = "GAME_DATA_COLLECTION_CONFLICT";
  constructor(message = "The collection document version has changed.") { super(message); this.name = "GameDataCollectionConflictError"; }
}
export class InvalidGameDataCollectionInputError extends Error {
  readonly code = "INVALID_GAME_DATA_COLLECTION_INPUT";
  constructor(message: string) { super(message); this.name = "InvalidGameDataCollectionInputError"; }
}
export class GameDataCollectionQueryIndexConflictError extends Error {
  readonly code = "GAME_DATA_QUERY_INDEX_CONFLICT";
  constructor(message = "The query index declaration already exists.") { super(message); this.name = "GameDataCollectionQueryIndexConflictError"; }
}

export type GameDataCollectionSchema = GameDataSchema;
