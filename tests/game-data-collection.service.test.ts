import assert from "node:assert/strict";
import test from "node:test";
import { GameDataCollectionService } from "../src/game-data/game-data-collection.service.js";
import { GameDataCollectionConflictError } from "../src/game-data/game-data-collection.types.js";
import type { GameDataCollectionDocument, GameDataCollectionQueryIndex, GameDataCollectionRepository } from "../src/game-data/game-data-collection.types.js";
import { GameDataSchemaService } from "../src/game-data/game-data-schema.service.js";
import type { GameDataSchemaRepository, GameDataSchemaVersion } from "../src/game-data/game-data-schema.types.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const app = "game-one" as AppId;
const user = "player-one" as AppUserId;
const capabilities: AppCapabilityChecker = { async assertEnabled() {}, async isEnabled() { return true; } };

class MemorySchemas implements GameDataSchemaRepository {
  rows = new Map<string, GameDataSchemaVersion>();
  async createSchemaVersion(input: GameDataSchemaVersion) {
    const key = [input.appId,input.collection,input.version].join(":");
    if (this.rows.has(key)) throw new Error("duplicate schema version");
    this.rows.set(key,input); return input;
  }
  async getSchemaVersion(input: {appId:AppId;collection:string;version:number}) {
    return this.rows.get([input.appId,input.collection,input.version].join(":")) ?? null;
  }
}
class MemoryCollections implements GameDataCollectionRepository {
  rows = new Map<string,GameDataCollectionDocument>();
  key(x:{appId:AppId;appUserId:AppUserId;collection:string;documentId:string}) {
    return [x.appId,x.appUserId,x.collection,x.documentId].join(":");
  }
  async getDocument(input:{appId:AppId;appUserId:AppUserId;collection:string;documentId:string}) {
    return this.rows.get(this.key(input)) ?? null;
  }
  async putDocument(input:{appId:AppId;appUserId:AppUserId;collection:string;documentId:string;schemaVersion:number;data:Readonly<Record<string,unknown>>;expectedVersion:number;now:Date}) {
    const key=this.key(input), old=this.rows.get(key);
    if ((old?.version ?? 0)!==input.expectedVersion) return null;
    const row:GameDataCollectionDocument={...input,version:(old?.version ?? 0)+1,createdAt:old?.createdAt ?? input.now,updatedAt:input.now};
    this.rows.set(key,row); return row;
  }
  indexes = new Map<string, GameDataCollectionQueryIndex>();
  async createQueryIndex(input:{appId:AppId;collection:string;schemaVersion:number;field:string;now:Date}) {
    const key=[input.appId,input.collection,input.schemaVersion,input.field].join(":");
    if(this.indexes.has(key)) throw new Error("duplicate index");
    const row={...input,createdAt:input.now}; this.indexes.set(key,row); return row;
  }
  async hasQueryIndex(input:{appId:AppId;collection:string;schemaVersion:number;field:string}) {
    return this.indexes.has([input.appId,input.collection,input.schemaVersion,input.field].join(":"));
  }
  async queryDocuments(input:{appId:AppId;appUserId:AppUserId;collection:string;schemaVersion:number;field:string;equals:string|number|boolean;afterId:string|null;limit:number}) {
    const key=[input.appId,input.collection,input.schemaVersion,input.field].join(":");
    if(!this.indexes.has(key)) return [];
    return [...this.rows.values()].filter(x=>x.appId===input.appId && x.appUserId===input.appUserId && x.collection===input.collection && x.schemaVersion===input.schemaVersion && x.data[input.field]===input.equals && (input.afterId===null || x.documentId>input.afterId)).sort((a,b)=>a.documentId.localeCompare(b.documentId)).slice(0,input.limit);
  }
  async listDocuments(input:{appId:AppId;appUserId:AppUserId;collection:string;afterId:string|null;limit:number}) {
    return [...this.rows.values()].filter(x=>x.appId===input.appId && x.appUserId===input.appUserId && x.collection===input.collection && (input.afterId===null || x.documentId>input.afterId)).sort((a,b)=>a.documentId.localeCompare(b.documentId)).slice(0,input.limit);
  }
}

test("collection documents require schema validation and optimistic versions", async () => {
  const schemas = new MemorySchemas();
  const schemaService = new GameDataSchemaService(schemas,{capabilities});
  await schemaService.registerSchema({appId:app,collection:"inventory",version:1,schema:{type:"object",properties:{coins:{type:"integer",minimum:0}},required:["coins"],additionalProperties:false}});
  const service = new GameDataCollectionService(new MemoryCollections(),schemaService,capabilities);
  const created=await service.put({appId:app,appUserId:user,collection:"inventory",documentId:"main",schemaVersion:1,data:{coins:5},expectedVersion:0});
  assert.equal(created.version,1);
  const updated=await service.put({appId:app,appUserId:user,collection:"inventory",documentId:"main",schemaVersion:1,data:{coins:8},expectedVersion:1});
  assert.equal(updated.version,2);
  await assert.rejects(()=>service.put({appId:app,appUserId:user,collection:"inventory",documentId:"main",schemaVersion:1,data:{coins:9},expectedVersion:1}),GameDataCollectionConflictError);
  await assert.rejects(()=>service.put({appId:app,appUserId:user,collection:"inventory",documentId:"bad",schemaVersion:1,data:{coins:-1},expectedVersion:0}),{code:"GAME_DATA_SCHEMA_VALIDATION_FAILED"});
  await assert.rejects(()=>service.put({appId:app,appUserId:user,collection:"inventory",documentId:"unsafe",schemaVersion:1,data:JSON.parse('{"__proto__":{"polluted":true}}'),expectedVersion:0}),{code:"INVALID_GAME_DATA_COLLECTION_INPUT"});
});

test("collection listing uses bounded keyset cursors and app/player scope", async () => {
  const schemas=new MemorySchemas();
  const schemaService=new GameDataSchemaService(schemas,{capabilities});
  await schemaService.registerSchema({appId:app,collection:"items",version:1,schema:{type:"object"}});
  const repository=new MemoryCollections();
  const service=new GameDataCollectionService(repository,schemaService,capabilities);
  for (const documentId of ["a","b","c"]) await service.put({appId:app,appUserId:user,collection:"items",documentId,schemaVersion:1,data:{},expectedVersion:0});
  const first=await service.list({appId:app,appUserId:user,collection:"items",limit:2});
  assert.deepEqual(first.items.map(x=>x.documentId),["a","b"]);
  assert.equal(first.nextCursor,"b");
  const second=await service.list({appId:app,appUserId:user,collection:"items",cursor:first.nextCursor,limit:2});
  assert.deepEqual(second.items.map(x=>x.documentId),["c"]);
  assert.equal(second.nextCursor,null);
  await assert.rejects(()=>service.list({appId:app,appUserId:user,collection:"items",limit:101}),{code:"INVALID_GAME_DATA_COLLECTION_INPUT"});
});


test("declared query indexes allow bounded, schema-typed equality queries only", async () => {
  const schemas = new MemorySchemas();
  const schemaService = new GameDataSchemaService(schemas, { capabilities });
  await schemaService.registerSchema({
    appId: app, collection: "inventory", version: 1,
    schema: { type: "object", properties: {
      category: { type: "string", enum: ["weapon", "potion"] },
      coins: { type: "integer", minimum: 0 },
      attributes: { type: "object" },
    }, required: ["category", "coins"], additionalProperties: false },
  });
  const repository = new MemoryCollections();
  const service = new GameDataCollectionService(repository, schemaService, capabilities);
  for (const [documentId, category, coins] of [
    ["a", "weapon", 10], ["b", "potion", 20], ["c", "weapon", 30],
  ] as const) {
    await service.put({ appId: app, appUserId: user, collection: "inventory", documentId,
      schemaVersion: 1, data: { category, coins }, expectedVersion: 0 });
  }
  await assert.rejects(() => service.query({
    appId: app, appUserId: user, collection: "inventory", schemaVersion: 1,
    field: "category", equals: "weapon",
  }), { code: "INVALID_GAME_DATA_COLLECTION_INPUT" });

  await service.declareQueryIndex({ appId: app, collection: "inventory", schemaVersion: 1, field: "category" });
  const page = await service.query({
    appId: app, appUserId: user, collection: "inventory", schemaVersion: 1,
    field: "category", equals: "weapon", limit: 1,
  });
  assert.deepEqual(page.items.map(row => row.documentId), ["a"]);
  assert.equal(page.nextCursor, "a");
  const next = await service.query({
    appId: app, appUserId: user, collection: "inventory", schemaVersion: 1,
    field: "category", equals: "weapon", cursor: page.nextCursor, limit: 1,
  });
  assert.deepEqual(next.items.map(row => row.documentId), ["c"]);
  await assert.rejects(() => service.query({
    appId: app, appUserId: user, collection: "inventory", schemaVersion: 1,
    field: "category", equals: "armor",
  }), { code: "GAME_DATA_SCHEMA_VALIDATION_FAILED" });
  await assert.rejects(() => service.declareQueryIndex({
    appId: app, collection: "inventory", schemaVersion: 1, field: "attributes",
  }), { code: "INVALID_GAME_DATA_COLLECTION_INPUT" });
  await assert.rejects(() => service.declareQueryIndex({
    appId: app, collection: "inventory", schemaVersion: 1, field: "not_a_field",
  }), { code: "INVALID_GAME_DATA_COLLECTION_INPUT" });
});
