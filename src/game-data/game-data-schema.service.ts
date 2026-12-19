import type { AppId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { GameDataSchema, GameDataSchemaRepository, GameDataSchemaVersion } from "./game-data-schema.types.js";
import { GameDataSchemaValidationError, InvalidGameDataSchemaError } from "./game-data-schema.types.js";
import { assertGameDataSchemaValue, validateGameDataSchema } from "./game-data-schema.validator.js";

export interface GameDataSchemaServiceOptions {
  readonly capabilities: AppCapabilityChecker;
  readonly now?: () => Date;
  readonly maxSchemaBytes?: number;
}

const DEFAULT_MAX_SCHEMA_BYTES = 16 * 1024;
const COLLECTION_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

export class GameDataSchemaService {
  private readonly now: () => Date;
  private readonly maxSchemaBytes: number;

  constructor(
    private readonly repository: GameDataSchemaRepository,
    private readonly options: GameDataSchemaServiceOptions,
  ) {
    if (!options?.capabilities) throw new TypeError("GameDataSchemaService requires an AppCapabilityChecker.");
    this.now = options.now ?? (() => new Date());
    this.maxSchemaBytes = options.maxSchemaBytes ?? DEFAULT_MAX_SCHEMA_BYTES;
    if (!Number.isSafeInteger(this.maxSchemaBytes) || this.maxSchemaBytes < 256 || this.maxSchemaBytes > DEFAULT_MAX_SCHEMA_BYTES) {
      throw new TypeError("maxSchemaBytes must be an integer between 256 and 16384.");
    }
  }

  async registerSchema(input: {
    readonly appId: AppId;
    readonly collection: string;
    readonly version: number;
    readonly schema: GameDataSchema;
  }): Promise<GameDataSchemaVersion> {
    this.validateIdentity(input.appId, input.collection);
    if (!Number.isSafeInteger(input.version) || input.version < 1 || input.version > 2_147_483_647) {
      throw new InvalidGameDataSchemaError("Schema version must be a positive 32-bit integer.");
    }
    await this.options.capabilities.assertEnabled(input.appId, "gameData");
    validateGameDataSchema(input.schema);
    const serialized = JSON.stringify(input.schema);
    if (serialized === undefined || Buffer.byteLength(serialized, "utf8") > this.maxSchemaBytes) {
      throw new InvalidGameDataSchemaError(`Schema cannot exceed ${this.maxSchemaBytes} bytes.`);
    }
    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError("Game Data schema clock must return a valid Date.");
    return this.repository.createSchemaVersion({
      appId: input.appId,
      collection: input.collection,
      version: input.version,
      schema: input.schema,
      createdAt: new Date(now.getTime()),
    });
  }

  async getSchemaVersion(input: {
    readonly appId: AppId;
    readonly collection: string;
    readonly version: number;
  }): Promise<GameDataSchemaVersion | null> {
    this.validateIdentity(input.appId, input.collection);
    if (!Number.isSafeInteger(input.version) || input.version < 1 || input.version > 2_147_483_647) {
      throw new InvalidGameDataSchemaError("Schema version must be a positive integer.");
    }
    await this.options.capabilities.assertEnabled(input.appId, "gameData");
    return this.repository.getSchemaVersion(input);
  }

  async validateDocument(input: {
    readonly appId: AppId;
    readonly collection: string;
    readonly version: number;
    readonly document: unknown;
  }): Promise<void> {
    const schema = await this.getSchemaVersion(input);
    if (!schema) throw new GameDataSchemaValidationError("The requested Game Data schema version does not exist.");
    assertGameDataSchemaValue(schema.schema, input.document);
  }

  private validateIdentity(appId: AppId, collection: string): void {
    if (typeof appId !== "string" || !appId.trim() || typeof collection !== "string" || !COLLECTION_PATTERN.test(collection)) {
      throw new InvalidGameDataSchemaError("A valid application ID and collection name are required.");
    }
  }
}
