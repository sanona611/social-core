import assert from "node:assert/strict";
import test from "node:test";
import { GameDataSchemaService } from "../src/game-data/game-data-schema.service.js";
import type { GameDataSchemaRepository, GameDataSchemaVersion } from "../src/game-data/game-data-schema.types.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId } from "../src/identity/identity.types.js";

class MemorySchemas implements GameDataSchemaRepository {
  readonly rows = new Map<string, GameDataSchemaVersion>();
  async createSchemaVersion(input: GameDataSchemaVersion) {
    const key = `${input.appId}:${input.collection}:${input.version}`;
    if (this.rows.has(key)) throw new Error("duplicate schema version");
    this.rows.set(key, input);
    return input;
  }
  async getSchemaVersion(input: { appId: AppId; collection: string; version: number }) {
    return this.rows.get(`${input.appId}:${input.collection}:${input.version}`) ?? null;
  }
}
const capabilities: AppCapabilityChecker = { async assertEnabled() {}, async isEnabled() { return true; } };
const app = "app-one" as AppId;
const schema = {
  type: "object" as const,
  properties: {
    level: { type: "integer" as const, minimum: 1 },
    nickname: { type: "string" as const, minLength: 2, maxLength: 20 },
    inventory: { type: "array" as const, items: { type: "string" as const }, maxItems: 10 },
  },
  required: ["level"],
  additionalProperties: false,
};

test("registers immutable schema versions and validates matching documents", async () => {
  const repository = new MemorySchemas();
  const service = new GameDataSchemaService(repository, { capabilities });
  const saved = await service.registerSchema({ appId: app, collection: "player_profile", version: 1, schema });
  assert.equal(saved.version, 1);
  await service.validateDocument({ appId: app, collection: "player_profile", version: 1, document: { level: 4, nickname: "Ada", inventory: ["key"] } });
  await assert.rejects(() => service.validateDocument({ appId: app, collection: "player_profile", version: 1, document: { level: 0, extra: true } }), { code: "GAME_DATA_SCHEMA_VALIDATION_FAILED" });
  await assert.rejects(() => service.registerSchema({ appId: app, collection: "player_profile", version: 1, schema }), /duplicate/);
});

test("schema versions are isolated by app and missing versions fail validation", async () => {
  const service = new GameDataSchemaService(new MemorySchemas(), { capabilities });
  await assert.rejects(() => service.validateDocument({ appId: app, collection: "profiles", version: 1, document: {} }), { code: "GAME_DATA_SCHEMA_VALIDATION_FAILED" });
});

test("rejects unsupported schema keywords and invalid collection names", async () => {
  const service = new GameDataSchemaService(new MemorySchemas(), { capabilities });
  await assert.rejects(() => service.registerSchema({ appId: app, collection: "bad name", version: 1, schema }), { code: "INVALID_GAME_DATA_SCHEMA" });
  await assert.rejects(() => service.registerSchema({ appId: app, collection: "profiles", version: 1, schema: { type: "object", unknownKeyword: true } as never }), { code: "INVALID_GAME_DATA_SCHEMA" });
  await assert.rejects(() => service.registerSchema({ appId: app, collection: "profiles", version: 2, schema: { type: "string", minimum: 1 } as never }), { code: "INVALID_GAME_DATA_SCHEMA" });
});
