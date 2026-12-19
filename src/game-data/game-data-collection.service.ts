import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { GameDataSchemaService } from "./game-data-schema.service.js";
import type { GameDataCollectionDocument, GameDataCollectionRepository } from "./game-data-collection.types.js";
import { GameDataCollectionConflictError, InvalidGameDataCollectionInputError } from "./game-data-collection.types.js";

const COLLECTION = /^[a-z][a-z0-9_-]{0,63}$/;
const DOCUMENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_DOCUMENT_BYTES = 16 * 1024;
const MAX_PAGE_SIZE = 100;

export class GameDataCollectionService {
  constructor(
    private readonly repository: GameDataCollectionRepository,
    private readonly schemas: GameDataSchemaService,
    private readonly capabilities: AppCapabilityChecker,
    private readonly now: () => Date = () => new Date(),
  ) {}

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
    const serialized = JSON.stringify(input.data);
    if (!input.data || typeof input.data !== "object" || Array.isArray(input.data) ||
        serialized === undefined || Buffer.byteLength(serialized, "utf8") > MAX_DOCUMENT_BYTES) {
      throw new InvalidGameDataCollectionInputError("Collection data must be a JSON object no larger than 16384 bytes.");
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

  private validateIdentity(input: { appId: AppId; appUserId: AppUserId; collection: string; documentId?: string }): void {
    if (typeof input.appId !== "string" || !input.appId.trim() ||
        typeof input.appUserId !== "string" || !input.appUserId.trim() ||
        !COLLECTION.test(input.collection) ||
        (input.documentId !== undefined && !DOCUMENT_ID.test(input.documentId))) {
      throw new InvalidGameDataCollectionInputError("Valid app, player, collection, and document identifiers are required.");
    }
  }
}
