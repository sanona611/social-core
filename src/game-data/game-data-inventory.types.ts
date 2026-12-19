import type { AppId, AppUserId } from "../identity/identity.types.js";

export type GameDataItemMode = "stackable" | "unique";
export interface GameDataCatalogItem {
  readonly appId: AppId; readonly itemKey: string; readonly version: number;
  readonly mode: GameDataItemMode; readonly maxStack: number | null;
  readonly equippable: boolean; readonly attributes: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
}
export interface GameDataStackBalance {
  readonly appId: AppId; readonly appUserId: AppUserId; readonly itemKey: string;
  readonly definitionVersion: number; readonly quantity: number; readonly updatedAt: Date;
}
export interface GameDataUniqueItem {
  readonly instanceId: string; readonly appId: AppId; readonly appUserId: AppUserId;
  readonly itemKey: string; readonly definitionVersion: number;
  readonly attributes: Readonly<Record<string, unknown>>; readonly createdAt: Date;
}
export interface GameDataEquippedItem {
  readonly appId: AppId; readonly appUserId: AppUserId; readonly slot: string;
  readonly instanceId: string; readonly itemKey: string; readonly definitionVersion: number;
  readonly equippedAt: Date;
}
export interface GameDataInventoryPage {
  readonly stacks: readonly GameDataStackBalance[];
  readonly instances: readonly GameDataUniqueItem[];
  readonly equipped: readonly GameDataEquippedItem[];
}
export interface GameDataInventoryRepository {
  registerItem(input: Omit<GameDataCatalogItem, "createdAt"> & { createdAt: Date }): Promise<GameDataCatalogItem>;
  getItem(input: { appId: AppId; itemKey: string; version: number }): Promise<GameDataCatalogItem | null>;
  grantStack(input: { appId: AppId; appUserId: AppUserId; itemKey: string; definitionVersion: number; quantity: number; idempotencyKey: string; now: Date }): Promise<GameDataStackBalance>;
  consumeStack(input: { appId: AppId; appUserId: AppUserId; itemKey: string; definitionVersion: number; quantity: number; idempotencyKey: string; now: Date }): Promise<GameDataStackBalance>;
  grantUnique(input: { appId: AppId; appUserId: AppUserId; itemKey: string; definitionVersion: number; attributes: Readonly<Record<string, unknown>>; idempotencyKey: string; instanceId: string; now: Date }): Promise<GameDataUniqueItem>;
  listInventory(input: { appId: AppId; appUserId: AppUserId; limit: number }): Promise<GameDataInventoryPage>;
  equip(input: { appId: AppId; appUserId: AppUserId; slot: string; instanceId: string; now: Date }): Promise<GameDataEquippedItem>;
  unequip(input: { appId: AppId; appUserId: AppUserId; slot: string }): Promise<boolean>;
}
export class InvalidGameDataInventoryInputError extends Error {
  readonly code = "INVALID_GAME_DATA_INVENTORY_INPUT";
  constructor(message: string) { super(message); this.name = "InvalidGameDataInventoryInputError"; }
}
export class GameDataCatalogConflictError extends Error {
  readonly code = "GAME_DATA_CATALOG_CONFLICT";
  constructor() { super("The catalog item version already exists."); this.name = "GameDataCatalogConflictError"; }
}
export class GameDataInventoryConflictError extends Error {
  readonly code = "GAME_DATA_INVENTORY_CONFLICT";
  constructor(message = "The inventory operation conflicts with the current state.") { super(message); this.name = "GameDataInventoryConflictError"; }
}
