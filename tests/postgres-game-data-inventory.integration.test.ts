import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PostgresGameDataInventoryPersistence } from "../src/postgres/game-data-inventory.persistence.js";
import { GameDataInventoryService } from "../src/game-data/game-data-inventory.service.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const databaseUrl=process.env.SOCIAL_CORE_ADMIN_DATABASE_URL??process.env.DATABASE_URL;
const capabilities:AppCapabilityChecker={async assertEnabled(){},async isEnabled(){return true;}};

test("PostgreSQL Game Data inventory enforces idempotency, stack bounds, unique instances, and tenant RLS",{skip:!databaseUrl},async()=>{
 const pool=new Pool({connectionString:databaseUrl,max:4});
 const suffix=randomUUID().replaceAll("-","");
 const appA=`inv-a-${suffix}` as AppId,appB=`inv-b-${suffix}` as AppId;
 const user=`inv-player-${suffix}` as AppUserId,role=`sc_inv_${suffix.slice(0,18)}`;
 let roleCreated=false;
 const service=new GameDataInventoryService(new PostgresGameDataInventoryPersistence(pool),capabilities);
 const now=new Date();
 try{
  await pool.query(`INSERT INTO social_apps(app_id,slug,display_name,status,created_at,updated_at)
   VALUES($1,$2,$2,'active',$4,$4),($3,$5,$5,'active',$4,$4)`,
   [appA,`inv-a-${suffix}`,appB,now,`inv-b-${suffix}`]);
  await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$3),($2,$3)",[appA,appB,user]);
  for(const appId of [appA,appB]){
   await service.registerItem({appId,itemKey:"potion",version:1,mode:"stackable",maxStack:100});
   await service.registerItem({appId,itemKey:"sword",version:1,mode:"unique",equippable:true});
  }
  const first=await service.grantStack({appId:appA,appUserId:user,itemKey:"potion",version:1,quantity:40,idempotencyKey:"reward-potion-0001"});
  assert.equal(first.quantity,40);
  const replay=await service.grantStack({appId:appA,appUserId:user,itemKey:"potion",version:1,quantity:40,idempotencyKey:"reward-potion-0001"});
  assert.equal(replay.quantity,40);
  await assert.rejects(()=>service.grantStack({appId:appA,appUserId:user,itemKey:"potion",version:1,quantity:41,idempotencyKey:"reward-potion-0001"}),{code:"GAME_DATA_INVENTORY_CONFLICT"});
  await Promise.all([
   service.grantStack({appId:appA,appUserId:user,itemKey:"potion",version:1,quantity:30,idempotencyKey:"parallel-potion-0001"}),
   service.grantStack({appId:appA,appUserId:user,itemKey:"potion",version:1,quantity:30,idempotencyKey:"parallel-potion-0002"}),
  ]);
  const balance=await service.list({appId:appA,appUserId:user});
  assert.equal(balance.stacks[0]?.quantity,100);
  await assert.rejects(()=>service.grantStack({appId:appA,appUserId:user,itemKey:"potion",version:1,quantity:1,idempotencyKey:"overflow-potion-0001"}),{code:"GAME_DATA_INVENTORY_CONFLICT"});
  const consumed=await service.consumeStack({appId:appA,appUserId:user,itemKey:"potion",version:1,quantity:100,idempotencyKey:"consume-potion-0001"});
  assert.equal(consumed.quantity,0);
  const sword=await service.grantUnique({appId:appA,appUserId:user,itemKey:"sword",version:1,idempotencyKey:"reward-sword-0001"});
  assert.ok(sword.instanceId);
  const equipped=await service.equip({appId:appA,appUserId:user,slot:"weapon",instanceId:sword.instanceId});
  assert.equal(equipped.instanceId,sword.instanceId);
  await assert.rejects(()=>service.equip({appId:appB,appUserId:user,slot:"weapon",instanceId:sword.instanceId}),{code:"GAME_DATA_INVENTORY_CONFLICT"});
  const inventory=await service.list({appId:appA,appUserId:user});
  assert.equal(inventory.stacks.length,0);
  assert.equal(inventory.instances.length,1);
  assert.equal(inventory.equipped.length,1);
  assert.equal(await service.unequip({appId:appA,appUserId:user,slot:"weapon"}),true);
  assert.equal((await service.list({appId:appB,appUserId:user})).instances.length,0);

  await pool.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`);
  roleCreated=true;
  const db=await pool.query("SELECT current_database() AS name");
  await pool.query(`GRANT CONNECT ON DATABASE "${db.rows[0].name}" TO "${role}"`);
  await pool.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
  await pool.query("INSERT INTO social_app_runtime_roles(role_name,app_id) VALUES($1,$2)",[role,appA]);
  await pool.query(`GRANT SELECT ON social_game_data_catalog_items,social_game_data_inventory_stacks,social_game_data_inventory_instances,social_game_data_inventory_operations,social_game_data_equipped_slots TO "${role}"`);
  const client=await pool.connect();
  try{
   await client.query("BEGIN");await client.query(`SET SESSION AUTHORIZATION "${role}"`);
   const rows=await client.query("SELECT app_id FROM social_game_data_inventory_instances WHERE app_user_id=$1",[user]);
   assert.ok(rows.rows.length>=1&&rows.rows.every(row=>row.app_id===appA));
   const other=await client.query("SELECT app_id FROM social_game_data_catalog_items WHERE app_id=$1",[appB]);
   assert.equal(other.rows.length,0);
  }finally{try{await client.query("ROLLBACK");}catch{}try{await client.query("RESET SESSION AUTHORIZATION");}catch{}client.release();}
 }finally{
  await pool.query("DELETE FROM social_app_runtime_roles WHERE role_name=$1",[role]);
  await pool.query("DELETE FROM social_game_data_inventory_operations WHERE app_id IN ($1,$2)",[appA,appB]);
  await pool.query("DELETE FROM social_game_data_inventory_instances WHERE app_id IN ($1,$2)",[appA,appB]);
  await pool.query("DELETE FROM social_game_data_inventory_stacks WHERE app_id IN ($1,$2)",[appA,appB]);
  await pool.query("ALTER TABLE social_game_data_catalog_items DISABLE TRIGGER social_game_data_catalog_immutable");
  try{await pool.query("DELETE FROM social_game_data_catalog_items WHERE app_id IN ($1,$2)",[appA,appB]);}
  finally{await pool.query("ALTER TABLE social_game_data_catalog_items ENABLE TRIGGER social_game_data_catalog_immutable");}
  await pool.query("DELETE FROM social_app_accounts WHERE app_id IN ($1,$2)",[appA,appB]);
  await pool.query("DELETE FROM social_apps WHERE app_id IN ($1,$2)",[appA,appB]);
  if(roleCreated){
   await pool.query(`REVOKE ALL PRIVILEGES ON social_game_data_catalog_items,social_game_data_inventory_stacks,social_game_data_inventory_instances,social_game_data_inventory_operations,social_game_data_equipped_slots FROM "${role}"`);
   await pool.query(`REVOKE ALL PRIVILEGES ON SCHEMA public FROM "${role}"`);
   const db=await pool.query("SELECT current_database() AS name");
   await pool.query(`REVOKE CONNECT ON DATABASE "${db.rows[0].name}" FROM "${role}"`);
   await pool.query(`DROP ROLE IF EXISTS "${role}"`);
  }
  await pool.end();
 }
});
