import type { AppId } from "../identity/identity.types.js";

export type GameDataSchemaType = "object" | "array" | "string" | "number" | "integer" | "boolean" | "null";
export type GameDataSchema =
  | { readonly type: "object"; readonly properties?: Readonly<Record<string, GameDataSchema>>; readonly required?: readonly string[]; readonly additionalProperties?: boolean }
  | { readonly type: "array"; readonly items?: GameDataSchema; readonly minItems?: number; readonly maxItems?: number }
  | { readonly type: "string"; readonly minLength?: number; readonly maxLength?: number; readonly enum?: readonly string[] }
  | { readonly type: "number" | "integer"; readonly minimum?: number; readonly maximum?: number; readonly enum?: readonly number[] }
  | { readonly type: "boolean"; readonly enum?: readonly boolean[] }
  | { readonly type: "null" };

export interface GameDataSchemaVersion {
  readonly appId: AppId;
  readonly collection: string;
  readonly version: number;
  readonly schema: GameDataSchema;
  readonly createdAt: Date;
}

export interface GameDataSchemaRepository {
  createSchemaVersion(input: Omit<GameDataSchemaVersion, "createdAt"> & { readonly createdAt: Date }): Promise<GameDataSchemaVersion>;
  getSchemaVersion(input: { readonly appId: AppId; readonly collection: string; readonly version: number }): Promise<GameDataSchemaVersion | null>;
}

export class InvalidGameDataSchemaError extends Error {
  readonly code = "INVALID_GAME_DATA_SCHEMA";
  constructor(message: string) { super(message); this.name = "InvalidGameDataSchemaError"; }
}
export class GameDataSchemaValidationError extends Error {
  readonly code = "GAME_DATA_SCHEMA_VALIDATION_FAILED";
  constructor(message: string) { super(message); this.name = "GameDataSchemaValidationError"; }
}

export class GameDataSchemaConflictError extends Error {
  readonly code = "GAME_DATA_SCHEMA_VERSION_CONFLICT";
  constructor(message = "The Game Data schema version already exists.") { super(message); this.name = "GameDataSchemaConflictError"; }
}
