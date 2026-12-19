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
    return this.idempotent(input.appId,input.idempotencyKey,"grant_stack",{...input},async c=>{
      const r=await c.query<StackRow>(`INSERT INTO social_game_data_inventory_stacks(app_id,app_user_id,item_key,definition_version,quantity,updated_at)
      SELECT $1,$2,$3,$4,$5,$6 FROM social_game_data_catalog_items i
      WHERE i.app_id=$1 AND i.item_key=$3 AND i.definition_version=$4 AND i.item_mode='stackable'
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
    return this.idempotent(input.appId,input.idempotencyKey,"consume_stack",{...input},async c=>{
      const r=await c.query<StackRow>(`UPDATE social_game_data_inventory_stacks SET quantity=quantity-$5,updated_at=$6
      WHERE app_id=$1 AND app_user_id=$2 AND item_key=$3 AND definition_version=$4 AND quantity >= $5
      RETURNING app_id,app_user_id,item_key,definition_version,quantity,updated_at`,
      [input.appId,input.appUserId,input.itemKey,input.definitionVersion,input.quantity,input.now]);
      if(!r.rows[0]) throw new GameDataInventoryConflictError("Insufficient item quantity.");
      const row=r.rows[0];
      if(row.quantity===0) await c.query(`DELETE FROM social_game_data_inventory_stacks WHERE app_id=$1 AND app_user_id=$2 AND item_key=$3 AND definition_version=$4`,[input.appId,input.appUserId,input.itemKey,input.definitionVersion]);
      return this.mapStack(row);
    });
  }
  async grantUnique(input:{appId:AppId;appUserId:AppUserId;itemKey:string;definitionVersion:number;attributes:Readonly<Record<string,unknown>>;idempotencyKey:string;instanceId:string;now:Date}):Promise<GameDataUniqueItem>{
    return this.idempotent(input.appId,input.idempotencyKey,"grant_unique",{...input},async c=>{
      const r=await c.query<InstanceRow>(`INSERT INTO social_game_data_inventory_instances(instance_id,app_id,app_user_id,item_key,definition_version,attributes,created_at)
      SELECT $1,$2,$3,$4,$5,$6::jsonb,$7 FROM social_game_data_catalog_items i
      WHERE i.app_id=$2 AND i.item_key=$4 AND i.definition_version=$5 AND i.item_mode='unique'
      RETURNING instance_id,app_id,app_user_id,item_key,definition_version,attributes,created_at`,
      [input.instanceId,input.appId,input.appUserId,input.itemKey,input.definitionVersion,JSON.stringify(input.attributes),input.now]);
      if(!r.rows[0]) throw new GameDataInventoryConflictError("Unique item definition is missing or not unique.");
      return this.mapInstance(r.rows[0]);
    });
  }
  async listInventory(input:{appId:AppId;appUserId:AppUserId;limit:number}):Promise<GameDataInventoryPage>{
    const [s,i]=await Promise.all([
      this.pool.query<StackRow>(`SELECT app_id,app_user_id,item_key,definition_version,quantity,updated_at FROM social_game_data_inventory_stacks WHERE app_id=$1 AND app_user_id=$2 ORDER BY item_key,definition_version LIMIT $3`,[input.appId,input.appUserId,input.limit]),
      this.pool.query<InstanceRow>(`SELECT instance_id,app_id,app_user_id,item_key,definition_version,attributes,created_at FROM social_game_data_inventory_instances WHERE app_id=$1 AND app_user_id=$2 ORDER BY created_at,instance_id LIMIT $3`,[input.appId,input.appUserId,input.limit])
    ]);
    return {stacks:s.rows.map(x=>this.mapStack(x)),instances:i.rows.map(x=>this.mapInstance(x))};
  }
  private async idempotent<T>(appId:AppId,key:string,kind:string,payload:unknown,operation:(c:PoolClient)=>Promise<T>):Promise<T>{
    const hash=createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const c=await this.pool.connect();
    try{
      await c.query("BEGIN");
      const inserted=await c.query(`INSERT INTO social_game_data_inventory_operations(app_id,idempotency_key,operation_kind,request_hash,result)
      VALUES($1,$2,$3,$4,'{}'::jsonb) ON CONFLICT(app_id,idempotency_key) DO NOTHING RETURNING idempotency_key`,[appId,key,kind,hash]);
      if(!inserted.rowCount){
        const prior=await c.query<{operation_kind:string;request_hash:string;result:T}>(`SELECT operation_kind,request_hash,result FROM social_game_data_inventory_operations WHERE app_id=$1 AND idempotency_key=$2 FOR UPDATE`,[appId,key]);
        const row=prior.rows[0];
        if(!row||row.operation_kind!==kind||row.request_hash!==hash) throw new GameDataInventoryConflictError("Idempotency key was already used for a different request.");
        if(!row.result||Object.keys(row.result as object).length===0) throw new GameDataInventoryConflictError("The previous idempotent operation has no committed result.");
        await c.query("COMMIT"); return row.result;
      }
      const result=await operation(c);
      await c.query(`UPDATE social_game_data_inventory_operations SET result=$3::jsonb WHERE app_id=$1 AND idempotency_key=$2`,[appId,key,JSON.stringify(result)]);
      await c.query("COMMIT"); return result;
    }catch(e){try{await c.query("ROLLBACK");}catch{} throw e;}finally{c.release();}
  }
  private code(e:unknown){return e&&typeof e==="object"&&"code"in e?(e as {code?:unknown}).code:undefined;}
  private mapCatalog(r:CatalogRow):GameDataCatalogItem{return {appId:r.app_id as AppId,itemKey:r.item_key,version:Number(r.definition_version),mode:r.item_mode,maxStack:r.max_stack===null?null:Number(r.max_stack),equippable:r.equippable,attributes:r.attributes,createdAt:r.created_at};}
  private mapStack(r:StackRow):GameDataStackBalance{return {appId:r.app_id as AppId,appUserId:r.app_user_id as AppUserId,itemKey:r.item_key,definitionVersion:Number(r.definition_version),quantity:Number(r.quantity),updatedAt:r.updated_at};}
  private mapInstance(r:InstanceRow):GameDataUniqueItem{return {instanceId:r.instance_id,appId:r.app_id as AppId,appUserId:r.app_user_id as AppUserId,itemKey:r.item_key,definitionVersion:Number(r.definition_version),attributes:r.attributes,createdAt:r.created_at};}
}
