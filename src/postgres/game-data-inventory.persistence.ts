import { createHash } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { GameDataCatalogItem, GameDataInventoryPage, GameDataInventoryRepository, GameDataStackBalance, GameDataUniqueItem } from "../game-data/game-data-inventory.types.js";
import { GameDataCatalogConflictError, GameDataInventoryConflictError } from "../game-data/game-data-inventory.types.js";

interface CatalogRow extends QueryResultRow { app_id:string; item_key:string; definition_version:number; item_mode:"stackable"|"unique"; max_stack:number|null; equippable:boolean; attributes:Record<string,unknown>; created_at:Date; }
interface StackRow extends QueryResultRow { app_id:string; app_user_id:string; item_key:string; definition_version:number; quantity:number; updated_at:Date; }
interface InstanceRow extends QueryResultRow { instance_id:string; app_id:string; app_user_id:string; item_key:string; definition_version:number; attributes:Record<string,unknown>; created_at:Date; }
const COLUMNS = "app_id,item_key,definition_version,item_mode,max_stack,equippable,attributes,created_at";
export class PostgresGameDataInventoryPersistence implements GameDataInventoryRepository {
  constructor(private readonly pool:Pool) {}
  async registerItem(input: Omit<GameDataCatalogItem,"createdAt">&{createdAt:Date}):Promise<GameDataCatalogItem>{
    try {
      const r=await this.pool.query<CatalogRow>(`INSERT INTO social_game_data_catalog_items(app_id,item_key,definition_version,item_mode,max_stack,equippable,attributes,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8) RETURNING ${COLUMNS}`,
      [input.appId,input.itemKey,input.version,input.mode,input.maxStack,input.equippable,JSON.stringify(input.attributes),input.createdAt]);
      return this.mapCatalog(r.rows[0]!);
    } catch(e){if(this.code(e)==="23505") throw new GameDataCatalogConflictError(); throw e;}
  }
  async getItem(input:{appId:AppId;itemKey:string;version:number}):Promise<GameDataCatalogItem|null>{
    const r=await this.pool.query<CatalogRow>(`SELECT ${COLUMNS} FROM social_game_data_catalog_items WHERE app_id=$1 AND item_key=$2 AND definition_version=$3`,[input.appId,input.itemKey,input.version]);
    return r.rows[0]?this.mapCatalog(r.rows[0]):null;
  }
  async grantStack(input:{appId:AppId;appUserId:AppUserId;itemKey:string;definitionVersion:number;quantity:number;idempotencyKey:string;now:Date}):Promise<GameDataStackBalance>{
    return this.idempotent(input.appId,input.idempotencyKey,"grant_stack",{appId:input.appId,appUserId:input.appUserId,itemKey:input.itemKey,definitionVersion:input.definitionVersion,quantity:input.quantity},async c=>{
      const r=await c.query<StackRow>(`INSERT INTO social_game_data_inventory_stacks(app_id,app_user_id,item_key,definition_version,quantity,updated_at)
      SELECT $1,$2,$3,$4,$5,$6 FROM social_game_data_catalog_items i
      WHERE i.app_id=$1 AND i.item_key=$3 AND i.definition_version=$4 AND i.item_mode='stackable' AND $5 <= i.max_stack
      ON CONFLICT(app_id,app_user_id,item_key,definition_version) DO UPDATE
      SET quantity=social_game_data_inventory_stacks.quantity+EXCLUDED.quantity,updated_at=EXCLUDED.updated_at
      WHERE social_game_data_inventory_stacks.quantity+EXCLUDED.quantity <= (
        SELECT max_stack FROM social_game_data_catalog_items WHERE app_id=$1 AND item_key=$3 AND definition_version=$4)
      RETURNING app_id,app_user_id,item_key,definition_version,quantity,updated_at`,
      [input.appId,input.appUserId,input.itemKey,input.definitionVersion,input.quantity,input.now]);
      if(!r.rows[0]) throw new GameDataInventoryConflictError("Item stack limit exceeded or catalog definition is invalid.");
      return this.mapStack(r.rows[0]);
    });
  }
  async consumeStack(input:{appId:AppId;appUserId:AppUserId;itemKey:string;definitionVersion:number;quantity:number;idempotencyKey:string;now:Date}):Promise<GameDataStackBalance>{
    return this.idempotent(input.appId,input.idempotencyKey,"consume_stack",{appId:input.appId,appUserId:input.appUserId,itemKey:input.itemKey,definitionVersion:input.definitionVersion,quantity:input.quantity},async c=>{
      const updated=await c.query<StackRow>(`UPDATE social_game_data_inventory_stacks SET quantity=quantity-$5,updated_at=$6
      WHERE app_id=$1 AND app_user_id=$2 AND item_key=$3 AND definition_version=$4 AND quantity > $5
      RETURNING app_id,app_user_id,item_key,definition_version,quantity,updated_at`,
      [input.appId,input.appUserId,input.itemKey,input.definitionVersion,input.quantity,input.now]);
      if(updated.rows[0]) return this.mapStack(updated.rows[0]);
      const removed=await c.query<StackRow>(`DELETE FROM social_game_data_inventory_stacks
      WHERE app_id=$1 AND app_user_id=$2 AND item_key=$3 AND definition_version=$4 AND quantity=$5
      RETURNING app_id,app_user_id,item_key,definition_version,0::integer AS quantity,$6::timestamptz AS updated_at`,
      [input.appId,input.appUserId,input.itemKey,input.definitionVersion,input.quantity,input.now]);
      if(!removed.rows[0]) throw new GameDataInventoryConflictError("Insufficient item quantity.");
      return this.mapStack(removed.rows[0]);
