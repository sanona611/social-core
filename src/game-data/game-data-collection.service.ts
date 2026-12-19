import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { GameDataSchemaService } from "./game-data-schema.service.js";
import type { GameDataCollectionDocument, GameDataCollectionQueryIndex, GameDataCollectionRepository } from "./game-data-collection.types.js";
import type { GameDataSchema } from "./game-data-schema.types.js";
import { assertGameDataSchemaValue } from "./game-data-schema.validator.js";
import { GameDataCollectionConflictError, InvalidGameDataCollectionInputError } from "./game-data-collection.types.js";

const COLLECTION = /^[a-z][a-z0-9_-]{0,63}$/;
const DOCUMENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_DOCUMENT_BYTES = 16 * 1024;
const MAX_PAGE_SIZE = 100;
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const QUERY_FIELD = /^[a-z][A-Za-z0-9_]{0,63}$/;

function queryableProperty(schema: GameDataSchema, field: string): GameDataSchema | null {
  if (schema.type !== "object" || !schema.properties) return null;
  const property = schema.properties[field];
  if (!property || !["string", "number", "integer", "boolean"].includes(property.type)) return null;
  return property;
}

function isSafeJson(value: unknown, depth = 0, count = { keys: 0 }): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (depth >= 8 || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.every(item => isSafeJson(item, depth + 1, count));
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    count.keys += 1;
    if (count.keys > 128 || !key || key.length > 128 || FORBIDDEN_KEYS.has(key) || !isSafeJson(child, depth + 1, count)) return false;
  }
  return true;
}

export class GameDataCollectionService {
  constructor(
    private readonly repository: GameDataCollectionRepository,
    private readonly schemas: GameDataSchemaService,
    private readonly capabilities: AppCapabilityChecker,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async declareQueryIndex(input: {
    appId: AppId; collection: string; schemaVersion: number; field: string;
  }): Promise<GameDataCollectionQueryIndex> {
    this.validateCollectionIdentity(input.appId, input.collection);
    if (!Number.isSafeInteger(input.schemaVersion) || input.schemaVersion < 1 ||
        typeof input.field !== "string" || !QUERY_FIELD.test(input.field)) {
      throw new InvalidGameDataCollectionInputError("A valid schema version and top-level field name are required.");
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    const version = await this.schemas.getSchemaVersion({
      appId: input.appId, collection: input.collection, version: input.schemaVersion,
    });
    if (!version || !queryableProperty(version.schema, input.field)) {
      throw new InvalidGameDataCollectionInputError("Query indexes require a declared top-level scalar property in the selected schema version.");
    }
    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError("Game Data clock must return a valid Date.");
    return this.repository.createQueryIndex({ ...input, now: new Date(now.getTime()) });
  }

  async query(input: {
    appId: AppId; appUserId: AppUserId; collection: string; schemaVersion: number;
    field: string; equals: string | number | boolean; cursor?: string | null; limit?: number;
  }): Promise<{ readonly items: readonly GameDataCollectionDocument[]; readonly nextCursor: string | null }> {
    this.validateIdentity(input);
    if (!Number.isSafeInteger(input.schemaVersion) || input.schemaVersion < 1 ||
        typeof input.field !== "string" || !QUERY_FIELD.test(input.field) ||
        !["string", "number", "boolean"].includes(typeof input.equals) ||
        (typeof input.equals === "number" && !Number.isFinite(input.equals))) {
      throw new InvalidGameDataCollectionInputError("Invalid collection query.");
    }
    const limit = input.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      throw new InvalidGameDataCollectionInputError("Collection page size must be between 1 and 100.");
    }
    const afterId = input.cursor ?? null;
    if (afterId !== null && !DOCUMENT_ID.test(afterId)) throw new InvalidGameDataCollectionInputError("Invalid collection cursor.");
    await this.capabilities.assertEnabled(input.appId, "gameData");
    const version = await this.schemas.getSchemaVersion({
      appId: input.appId, collection: input.collection, version: input.schemaVersion,
    });
    const property = version ? queryableProperty(version.schema, input.field) : null;
    if (!property) throw new InvalidGameDataCollectionInputError("The query field is not a scalar property in the selected schema version.");
    if (!await this.repository.hasQueryIndex({
      appId: input.appId, collection: input.collection, schemaVersion: input.schemaVersion, field: input.field,
    })) throw new InvalidGameDataCollectionInputError("The requested field has no declared query index.");
    assertGameDataSchemaValue(property, input.equals, `$.${input.field}`);
    const rows = await this.repository.queryDocuments({
      appId: input.appId, appUserId: input.appUserId, collection: input.collection,
      schemaVersion: input.schemaVersion, field: input.field, equals: input.equals,
      afterId, limit: limit + 1,
    });
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    return { items, nextCursor: hasMore ? items[items.length - 1]!.documentId : null };
  }

  async get(input: { appId: AppId; appUserId: AppUserId; collection: string; documentId: string }): Promise<GameDataCollectionDocument | null> {
    this.validateIdentity(input);
    await this.capabilities.assertEnabled(input.appId, "gameData");
    return this.repository.getDocument(input);
  }

  async put(input: {
    appId: AppId; appUserId: AppUserId; collection: string; documentId: string;
    schemaVersion: number; data: Readonly<Record<string, unknown>>; expectedVersion: number;
  }): Promise<GameDataCollectionDocument> {
    this.validateIdentity(input);
    if (!Number.isSafeInteger(input.schemaVersion) || input.schemaVersion < 1 ||
        !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
      throw new InvalidGameDataCollectionInputError("schemaVersion must be positive and expectedVersion must be non-negative.");
    }
    await this.capabilities.assertEnabled(input.appId, "gameData");
    if (!input.data || typeof input.data !== "object" || Array.isArray(input.data) ||
        (Object.getPrototypeOf(input.data) !== Object.prototype && Object.getPrototypeOf(input.data) !== null) ||
        !isSafeJson(input.data)) {
      throw new InvalidGameDataCollectionInputError("Collection data must be a bounded plain JSON object.");
    }
    let serialized: string | undefined;
    try { serialized = JSON.stringify(input.data); } catch {
      throw new InvalidGameDataCollectionInputError("Collection data must be valid JSON.");
    }
    if (serialized === undefined || Buffer.byteLength(serialized, "utf8") > MAX_DOCUMENT_BYTES) {
      throw new InvalidGameDataCollectionInputError("Collection data cannot exceed 16384 bytes.");
    }
    await this.schemas.validateDocument({
      appId: input.appId, collection: input.collection,
      version: input.schemaVersion, document: input.data,
    });
    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError("Game Data clock must return a valid Date.");
    const saved = await this.repository.putDocument({ ...input, now: new Date(now.getTime()) });
    if (!saved) throw new GameDataCollectionConflictError();
    return saved;
  }

  async list(input: {
    appId: AppId; appUserId: AppUserId; collection: string;
    cursor?: string | null; limit?: number;
  }): Promise<{ readonly items: readonly GameDataCollectionDocument[]; readonly nextCursor: string | null }> {
    this.validateIdentity(input);
    await this.capabilities.assertEnabled(input.appId, "gameData");
    const limit = input.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      throw new InvalidGameDataCollectionInputError("Collection page size must be between 1 and 100.");
    }
    const afterId = input.cursor ?? null;
    if (afterId !== null && !DOCUMENT_ID.test(afterId)) throw new InvalidGameDataCollectionInputError("Invalid collection cursor.");
    const rows = await this.repository.listDocuments({ ...input, afterId, limit: limit + 1 });
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    return { items, nextCursor: hasMore ? items[items.length - 1]!.documentId : null };
  }

  private validateCollectionIdentity(appId: AppId, collection: string): void {
    if (typeof appId !== "string" || !appId.trim() || !COLLECTION.test(collection)) {
      throw new InvalidGameDataCollectionInputError("Valid app and collection identifiers are required.");
    }
  }

  private validateIdentity(input: { appId: AppId; appUserId: AppUserId; collection: string; documentId?: string }): void {
    if (typeof input.appId !== "string" || !input.appId.trim() ||
        typeof input.appUserId !== "string" || !input.appUserId.trim() ||
        !COLLECTION.test(input.collection) ||
        (input.documentId !== undefined && !DOCUMENT_ID.test(input.documentId))) {
      throw new InvalidGameDataCollectionInputError("Valid app, player, collection, and document identifiers are required.");
    }
  }
}
