import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { PlayerGameData, PlayerGameDataDocument, PlayerGameDataRepository, GameDataValue } from "./game-data.types.js";
import { InvalidGameDataInputError } from "./game-data.types.js";

export interface GameDataServiceOptions {
  readonly capabilities: AppCapabilityChecker;
  readonly now?: () => Date;
  readonly maxDocumentBytes?: number;
}
const DEFAULT_MAX_DOCUMENT_BYTES = 16 * 1024;
const MAX_DEPTH = 8;
const MAX_KEYS = 128;
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function validateValue(value: unknown, depth: number, counter: { keys: number }): value is GameDataValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (depth > MAX_DEPTH || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.every(item => validateValue(item, depth + 1, counter));
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    counter.keys += 1;
    if (counter.keys > MAX_KEYS || !key || key.length > 128 || FORBIDDEN_KEYS.has(key) ||
        !validateValue(child, depth + 1, counter)) return false;
  }
  return true;
}

function validateDocument(value: unknown, maxBytes: number): asserts value is PlayerGameDataDocument {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new InvalidGameDataInputError("Game data must be a plain JSON object.");
  }
  const counter = { keys: 0 };
  if (!validateValue(value, 0, counter)) {
    throw new InvalidGameDataInputError("Game data contains an unsupported value, key, or nesting depth.");
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined || Buffer.byteLength(serialized, "utf8") > maxBytes) {
    throw new InvalidGameDataInputError(`Game data cannot exceed ${maxBytes} bytes.`);
  }
}

export class GameDataService {
  private readonly now: () => Date;
  private readonly maxDocumentBytes: number;
  constructor(
    private readonly repository: PlayerGameDataRepository,
    options: GameDataServiceOptions,
  ) {
    if (!options?.capabilities) throw new TypeError("GameDataService requires an AppCapabilityChecker.");
    this.now = options.now ?? (() => new Date());
    this.maxDocumentBytes = options.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
    if (!Number.isSafeInteger(this.maxDocumentBytes) || this.maxDocumentBytes < 256 || this.maxDocumentBytes > 1024 * 1024) {
      throw new TypeError("maxDocumentBytes must be an integer between 256 and 1048576.");
    }
  }

  async get(input: { readonly appId: AppId; readonly appUserId: AppUserId }): Promise<PlayerGameData> {
    this.validateIdentity(input.appId, input.appUserId);
    await this.requireCapability(input.appId);
    const existing = await this.repository.findPlayerData(input);
    return existing ?? {
      appId: input.appId, appUserId: input.appUserId, data: {},
      version: 0, createdAt: new Date(0), updatedAt: new Date(0),
    };
  }

  async update(input: {
    readonly appId: AppId;
    readonly appUserId: AppUserId;
    readonly patch: PlayerGameDataDocument;
  }): Promise<PlayerGameData> {
    this.validateIdentity(input.appId, input.appUserId);
    await this.requireCapability(input.appId);
    validateDocument(input.patch, this.maxDocumentBytes);
    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError("Game Data clock must return a valid Date.");
    return this.repository.mergePlayerData({ ...input, now: new Date(now.getTime()) });
  }

  private async requireCapability(appId: AppId): Promise<void> {
    await this.capabilities.assertEnabled(appId, "gameData");
  }
  private validateIdentity(appId: AppId, appUserId: AppUserId): void {
    if (typeof appId !== "string" || !appId.trim() || typeof appUserId !== "string" || !appUserId.trim()) {
      throw new InvalidGameDataInputError("Application and player identity are required.");
    }
  }
  private get capabilities(): AppCapabilityChecker { return this.optionsCapabilities; }
  private readonly optionsCapabilities: AppCapabilityChecker;
}
