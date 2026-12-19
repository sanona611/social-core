import { createHash } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { GameDataCatalogItem, GameDataEquippedItem, GameDataInventoryPage, GameDataInventoryRepository, GameDataStackBalance, GameDataUniqueItem } from "../game-data/game-data-inventory.types.js";
import { GameDataCatalogConflictError, GameDataInventoryConflictError } from "../game-data/game-data-inventory.types.js";
interface C extends QueryResultRow {app_id:string;item_key:string;definition_version:number;item_mode:"stackable"|"unique";max_stack:number|null;equippable:boolean;attributes:Record<string,unknown>;created_at:Date}
interface S extends QueryResultRow {app_id:string;app_user_id:string;item_key:string;definition_version:number;quantity:number;updated_at:Date}
interface I extends QueryResultRow {instance_id:string;app_id:string;app_user_id:string;item_key:string;definition_version:number;attributes:Record<string,unknown>;created_at:Date}
interface E extends QueryResultRow {app_id:string;app_user_id:string;slot_name:string;instance_id:string;item_key:string;definition_version:number;equipped_at:Date}
const COL="app_id,item_key,definition_version,item_mode,max_stack,equippable,attributes,created_at";
export class PostgresGameDataInventoryPersistence implements GameDataInventoryRepository {
 constructor(private readonly pool:Pool){}
 async registerItem(x:Omit<GameDataCatalogItem,"createdAt">&{createdAt:Date}):Promise<GameDataCatalogItem>{
  try{const r=await this.pool.query<C>(`INSERT INTO social_game_data_catalog_items(app_id,item_key,definition_version,item_mode,max_stack,equippable,attributes,created_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8) RETURNING ${COL}`,[x.appId,x.itemKey,x.version,x.mode,x.maxStack,x.equippable,JSON.stringify(x.attributes),x.createdAt]);return this.cat(r.rows[0]!);}
  catch(e){if(this.code(e)==="23505")throw new GameDataCatalogConflictError();throw e;}
 }
 async getItem(x:{appId:AppId;itemKey:string;version:number}):Promise<GameDataCatalogItem|null>{const r=await this.pool.query<C>(`SELECT ${COL} FROM social_game_data_catalog_items WHERE app_id=$1 AND item_key=$2 AND definition_version=$3`,[x.appId,x.itemKey,x.version]);return r.rows[0]?this.cat(r.rows[0]):null;}
 async grantStack(x:{appId:AppId;appUserId:AppUserId;itemKey:string;definitionVersion:number;quantity:number;idempotencyKey:string;now:Date}):Promise<GameDataStackBalance>{
  return this.once(x.appId,x.idempotencyKey,"grant_stack",{appId:x.appId,appUserId:x.appUserId,itemKey:x.itemKey,definitionVersion:x.definitionVersion,quantity:x.quantity},async c=>{
   const r=await c.query<S>(`INSERT INTO social_game_data_inventory_stacks(app_id,app_user_id,item_key,definition_version,quantity,updated_at) SELECT $1::varchar(128),$2::varchar(128),$3::varchar(64),$4::integer,$5::integer,$6::timestamptz FROM social_game_data_catalog_items WHERE app_id=$1::varchar(128) AND item_key=$3::varchar(64) AND definition_version=$4::integer AND item_mode='stackable' AND $5<=max_stack ON CONFLICT(app_id,app_user_id,item_key,definition_version) DO UPDATE SET quantity=social_game_data_inventory_stacks.quantity+EXCLUDED.quantity,updated_at=EXCLUDED.updated_at WHERE social_game_data_inventory_stacks.quantity+EXCLUDED.quantity<=(SELECT max_stack FROM social_game_data_catalog_items WHERE app_id=$1::varchar(128) AND item_key=$3::varchar(64) AND definition_version=$4::integer) RETURNING app_id,app_user_id,item_key,definition_version,quantity,updated_at`,[x.appId,x.appUserId,x.itemKey,x.definitionVersion,x.quantity,x.now]);
   if(!r.rows[0])throw new GameDataInventoryConflictError("Stack limit exceeded or definition invalid.");return this.stack(r.rows[0]);
  });
 }
 async consumeStack(x:{appId:AppId;appUserId:AppUserId;itemKey:string;definitionVersion:number;quantity:number;idempotencyKey:string;now:Date}):Promise<GameDataStackBalance>{
  return this.once(x.appId,x.idempotencyKey,"consume_stack",{appId:x.appId,appUserId:x.appUserId,itemKey:x.itemKey,definitionVersion:x.definitionVersion,quantity:x.quantity},async c=>{
   const r=await c.query<S>(`UPDATE social_game_data_inventory_stacks SET quantity=quantity-$5,updated_at=$6 WHERE app_id=$1 AND app_user_id=$2 AND item_key=$3 AND definition_version=$4 AND quantity>=$5 RETURNING app_id,app_user_id,item_key,definition_version,quantity,updated_at`,[x.appId,x.appUserId,x.itemKey,x.definitionVersion,x.quantity,x.now]);
   if(!r.rows[0])throw new GameDataInventoryConflictError("Insufficient item quantity.");return this.stack(r.rows[0]);
  });
 }
 async grantUnique(x:{appId:AppId;appUserId:AppUserId;itemKey:string;definitionVersion:number;attributes:Readonly<Record<string,unknown>>;idempotencyKey:string;instanceId:string;now:Date}):Promise<GameDataUniqueItem>{
  return this.once(x.appId,x.idempotencyKey,"grant_unique",{appId:x.appId,appUserId:x.appUserId,itemKey:x.itemKey,definitionVersion:x.definitionVersion,attributes:x.attributes},async c=>{
   const r=await c.query<I>(`INSERT INTO social_game_data_inventory_instances(instance_id,app_id,app_user_id,item_key,definition_version,attributes,created_at) SELECT $1::uuid,$2::varchar(128),$3::varchar(128),$4::varchar(64),$5::integer,$6::jsonb,$7::timestamptz FROM social_game_data_catalog_items WHERE app_id=$2::varchar(128) AND item_key=$4::varchar(64) AND definition_version=$5::integer AND item_mode='unique' RETURNING instance_id,app_id,app_user_id,item_key,definition_version,attributes,created_at`,[x.instanceId,x.appId,x.appUserId,x.itemKey,x.definitionVersion,JSON.stringify(x.attributes),x.now]);
   if(!r.rows[0])throw new GameDataInventoryConflictError("Unique item definition is missing.");return this.instance(r.rows[0]);
  });
 }
 async equip(x:{appId:AppId;appUserId:AppUserId;slot:string;instanceId:string;now:Date}):Promise<GameDataEquippedItem>{
  try{const r=await this.pool.query<E>(`WITH saved AS (INSERT INTO social_game_data_equipped_slots(app_id,app_user_id,slot_name,instance_id,equipped_at) SELECT i.app_id,i.app_user_id,$3,$4,$5 FROM social_game_data_inventory_instances i JOIN social_game_data_catalog_items d ON d.app_id=i.app_id AND d.item_key=i.item_key AND d.definition_version=i.definition_version WHERE i.app_id=$1 AND i.app_user_id=$2 AND i.instance_id=$4 AND d.equippable ON CONFLICT(app_id,app_user_id,slot_name) DO UPDATE SET instance_id=EXCLUDED.instance_id,equipped_at=EXCLUDED.equipped_at RETURNING app_id,app_user_id,slot_name,instance_id,equipped_at) SELECT s.app_id,s.app_user_id,s.slot_name,s.instance_id,i.item_key,i.definition_version,s.equipped_at FROM saved s JOIN social_game_data_inventory_instances i USING(app_id,app_user_id,instance_id)`,[x.appId,x.appUserId,x.slot,x.instanceId,x.now]);if(!r.rows[0])throw new GameDataInventoryConflictError("Item is not owned or not equippable.");return this.equipped(r.rows[0]);}
  catch(e){if(this.code(e)==="23505")throw new GameDataInventoryConflictError("Item is already equipped in another slot.");throw e;}
 }
 async unequip(x:{appId:AppId;appUserId:AppUserId;slot:string}):Promise<boolean>{const r=await this.pool.query("DELETE FROM social_game_data_equipped_slots WHERE app_id=$1 AND app_user_id=$2 AND slot_name=$3",[x.appId,x.appUserId,x.slot]);return r.rowCount===1;}
 async listInventory(x:{appId:AppId;appUserId:AppUserId;limit:number}):Promise<GameDataInventoryPage>{
  const [s,i,e]=await Promise.all([
   this.pool.query<S>("SELECT app_id,app_user_id,item_key,definition_version,quantity,updated_at FROM social_game_data_inventory_stacks WHERE app_id=$1 AND app_user_id=$2 AND quantity>0 ORDER BY item_key,definition_version LIMIT $3",[x.appId,x.appUserId,x.limit]),
   this.pool.query<I>("SELECT instance_id,app_id,app_user_id,item_key,definition_version,attributes,created_at FROM social_game_data_inventory_instances WHERE app_id=$1 AND app_user_id=$2 ORDER BY created_at,instance_id LIMIT $3",[x.appId,x.appUserId,x.limit]),
   this.pool.query<E>("SELECT e.app_id,e.app_user_id,e.slot_name,e.instance_id,i.item_key,i.definition_version,e.equipped_at FROM social_game_data_equipped_slots e JOIN social_game_data_inventory_instances i USING(app_id,app_user_id,instance_id) WHERE e.app_id=$1 AND e.app_user_id=$2 ORDER BY e.slot_name LIMIT $3",[x.appId,x.appUserId,x.limit])
  ]);
  return {stacks:s.rows.map(r=>this.stack(r)),instances:i.rows.map(r=>this.instance(r)),equipped:e.rows.map(r=>this.equipped(r))};
 }
 private async once<T>(app:AppId,key:string,kind:string,payload:unknown,fn:(c:PoolClient)=>Promise<T>):Promise<T>{
  const hash=createHash("sha256").update(JSON.stringify(payload)).digest("hex"),c=await this.pool.connect();
  try{await c.query("BEGIN");const ins=await c.query("INSERT INTO social_game_data_inventory_operations(app_id,idempotency_key,operation_kind,request_hash,result) VALUES($1,$2,$3,$4,'{}') ON CONFLICT DO NOTHING RETURNING idempotency_key",[app,key,kind,hash]);
   if(!ins.rowCount){const q=await c.query<{operation_kind:string;request_hash:string;result:T}>("SELECT operation_kind,request_hash,result FROM social_game_data_inventory_operations WHERE app_id=$1 AND idempotency_key=$2 FOR UPDATE",[app,key]);const old=q.rows[0];if(!old||old.operation_kind!==kind||old.request_hash!==hash)throw new GameDataInventoryConflictError("Idempotency key payload conflict.");if(!old.result||!Object.keys(old.result as object).length)throw new GameDataInventoryConflictError("Missing idempotent result.");await c.query("COMMIT");const out={...(old.result as Record<string,unknown>)};for(const k of ["createdAt","updatedAt"])if(typeof out[k]==="string")out[k]=new Date(out[k] as string);return out as T;}
   const result=await fn(c);await c.query("UPDATE social_game_data_inventory_operations SET result=$3::jsonb WHERE app_id=$1 AND idempotency_key=$2",[app,key,JSON.stringify(result)]);await c.query("COMMIT");return result;
  }catch(e){try{await c.query("ROLLBACK");}catch{}throw e;}finally{c.release();}
 }
 private code(e:unknown){return e&&typeof e==="object"&&"code"in e?(e as {code?:unknown}).code:undefined;}
 private cat(r:C):GameDataCatalogItem{return {appId:r.app_id as AppId,itemKey:r.item_key,version:Number(r.definition_version),mode:r.item_mode,maxStack:r.max_stack===null?null:Number(r.max_stack),equippable:r.equippable,attributes:r.attributes,createdAt:r.created_at};}
 private stack(r:S):GameDataStackBalance{return {appId:r.app_id as AppId,appUserId:r.app_user_id as AppUserId,itemKey:r.item_key,definitionVersion:Number(r.definition_version),quantity:Number(r.quantity),updatedAt:r.updated_at};}
 private instance(r:I):GameDataUniqueItem{return {instanceId:r.instance_id,appId:r.app_id as AppId,appUserId:r.app_user_id as AppUserId,itemKey:r.item_key,definitionVersion:Number(r.definition_version),attributes:r.attributes,createdAt:r.created_at};}
 private equipped(r:E):GameDataEquippedItem{return {appId:r.app_id as AppId,appUserId:r.app_user_id as AppUserId,slot:r.slot_name,instanceId:r.instance_id,itemKey:r.item_key,definitionVersion:Number(r.definition_version),equippedAt:r.equipped_at};}
}
