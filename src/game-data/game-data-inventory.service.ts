import { randomUUID } from "node:crypto";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { GameDataCatalogItem, GameDataEquippedItem, GameDataInventoryPage, GameDataInventoryRepository, GameDataItemMode } from "./game-data-inventory.types.js";
import { GameDataCatalogConflictError, InvalidGameDataInventoryInputError } from "./game-data-inventory.types.js";

const ITEM_KEY = /^[a-z][a-z0-9._-]{0,63}$/;
const IDEMPOTENCY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
function safeJson(value: unknown, depth = 0, count = { keys: 0 }): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (depth >= 8 || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.every(item => safeJson(item, depth + 1, count));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    count.keys += 1;
    if (count.keys > 128 || !key || key.length > 128 ||
        ["__proto__", "prototype", "constructor"].includes(key) ||
        !safeJson(child, depth + 1, count)) return false;
  }
  return true;
}
function validAttributes(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value) || !safeJson(value)) return false;
  let json: string | undefined;
  try { json = JSON.stringify(value); } catch { return false; }
  return json !== undefined && Buffer.byteLength(json, "utf8") <= 4096;
}
export class GameDataInventoryService {
  constructor(private readonly repository: GameDataInventoryRepository, private readonly capabilities: AppCapabilityChecker, private readonly now: () => Date = () => new Date()) {}
  async registerItem(input: { appId: AppId; itemKey: string; version: number; mode: GameDataItemMode; maxStack?: number; equippable?: boolean; attributes?: Readonly<Record<string, unknown>> }): Promise<GameDataCatalogItem> {
    this.identity(input.appId, input.itemKey);
    if (!Number.isSafeInteger(input.version) || input.version < 1 || !["stackable", "unique"].includes(input.mode) ||
        (input.mode === "stackable" && (!Number.isSafeInteger(input.maxStack) || input.maxStack! < 1 || input.maxStack! > 1_000_000)) ||
        (input.mode === "unique" && input.maxStack !== undefined) ||
        (input.equippable === true && input.mode !== "unique") || !validAttributes(input.attributes ?? {})) {
      throw new InvalidGameDataInventoryInputError("Invalid catalog item definition.");
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    const now = this.clock();
    try { return await this.repository.registerItem({ ...input, maxStack: input.mode === "stackable" ? input.maxStack! : null, equippable: input.equippable ?? false, attributes: input.attributes ?? {}, createdAt: now }); }
    catch (error) { if (error instanceof GameDataCatalogConflictError) throw error; throw error; }
  }
  async grantStack(input: { appId: AppId; appUserId: AppUserId; itemKey: string; version: number; quantity: number; idempotencyKey: string }) {
    this.playerIdentity(input);
    if (!Number.isSafeInteger(input.quantity) || input.quantity < 1 || input.quantity > 1_000_000 || !IDEMPOTENCY.test(input.idempotencyKey)) throw new InvalidGameDataInventoryInputError("Invalid grant quantity or idempotency key.");
    await this.capabilities.assertEnabled(input.appId, "gameData");
    const item = await this.item(input.appId, input.itemKey, input.version);
    if (item.mode !== "stackable") throw new InvalidGameDataInventoryInputError("The item is not stackable.");
    return this.repository.grantStack({ appId: input.appId, appUserId: input.appUserId, itemKey: input.itemKey, definitionVersion: input.version, quantity: input.quantity, idempotencyKey: input.idempotencyKey, now: this.clock() });
  }
  async consumeStack(input: { appId: AppId; appUserId: AppUserId; itemKey: string; version: number; quantity: number; idempotencyKey: string }) {
    this.playerIdentity(input);
    if (!Number.isSafeInteger(input.quantity) || input.quantity < 1 || input.quantity > 1_000_000 || !IDEMPOTENCY.test(input.idempotencyKey)) throw new InvalidGameDataInventoryInputError("Invalid consume quantity or idempotency key.");
    await this.capabilities.assertEnabled(input.appId, "gameData");
    const item = await this.item(input.appId, input.itemKey, input.version);
    if (item.mode !== "stackable") throw new InvalidGameDataInventoryInputError("The item is not stackable.");
    return this.repository.consumeStack({ appId: input.appId, appUserId: input.appUserId, itemKey: input.itemKey, definitionVersion: input.version, quantity: input.quantity, idempotencyKey: input.idempotencyKey, now: this.clock() });
  }
  async grantUnique(input: { appId: AppId; appUserId: AppUserId; itemKey: string; version: number; attributes?: Readonly<Record<string, unknown>>; idempotencyKey: string }) {
    this.playerIdentity(input);
    if (!IDEMPOTENCY.test(input.idempotencyKey) || !validAttributes(input.attributes ?? {})) throw new InvalidGameDataInventoryInputError("Invalid unique item attributes or idempotency key.");
    await this.capabilities.assertEnabled(input.appId, "gameData");
    const item = await this.item(input.appId, input.itemKey, input.version);
    if (item.mode !== "unique") throw new InvalidGameDataInventoryInputError("The item is not unique.");
    return this.repository.grantUnique({ appId: input.appId, appUserId: input.appUserId, itemKey: input.itemKey, definitionVersion: input.version, attributes: input.attributes ?? {}, idempotencyKey: input.idempotencyKey, instanceId: randomUUID(), now: this.clock() });
  }
  async equip(input: { appId: AppId; appUserId: AppUserId; slot: string; instanceId: string }): Promise<GameDataEquippedItem> {
    this.playerIdentity(input);
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(input.slot) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.instanceId)) {
      throw new InvalidGameDataInventoryInputError("Invalid equipment slot or item instance ID.");
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repository.equip({ appId: input.appId, appUserId: input.appUserId, slot: input.slot, instanceId: input.instanceId, now: this.clock() });
  }
  async unequip(input: { appId: AppId; appUserId: AppUserId; slot: string }): Promise<boolean> {
    this.playerIdentity(input);
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(input.slot)) throw new InvalidGameDataInventoryInputError("Invalid equipment slot.");
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repository.unequip({ appId: input.appId, appUserId: input.appUserId, slot: input.slot });
  }
  async list(input: { appId: AppId; appUserId: AppUserId; limit?: number }): Promise<GameDataInventoryPage> {
    this.playerIdentity(input); const limit = input.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new InvalidGameDataInventoryInputError("Inventory limit must be between 1 and 200.");
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repository.listInventory({ appId: input.appId, appUserId: input.appUserId, limit });
  }
  private async item(appId: AppId, itemKey: string, version: number) {
    const item = await this.repository.getItem({ appId, itemKey, version });
    if (!item) throw new InvalidGameDataInventoryInputError("Catalog item version does not exist.");
    return item;
  }
  private identity(appId: AppId, itemKey: string) { if (typeof appId !== "string" || !appId.trim() || !ITEM_KEY.test(itemKey)) throw new InvalidGameDataInventoryInputError("Invalid app or item key."); }
  private playerIdentity(input: { appId: AppId; appUserId: AppUserId; itemKey?: string }) {
    if (typeof input.appId !== "string" || !input.appId.trim() || typeof input.appUserId !== "string" || !input.appUserId.trim() || (input.itemKey !== undefined && !ITEM_KEY.test(input.itemKey))) throw new InvalidGameDataInventoryInputError("Invalid app, player, or item identifier.");
  }
  private clock() { const value = this.now(); if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new TypeError("Game Data inventory clock must return a valid Date."); return new Date(value.getTime()); }
}
