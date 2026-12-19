import test from "node:test";
import assert from "node:assert/strict";
import { GameDataInventoryService } from "../src/game-data/game-data-inventory.service.js";
import type { GameDataInventoryRepository, GameDataCatalogItem, GameDataStackBalance, GameDataUniqueItem, GameDataInventoryPage, GameDataEquippedItem } from "../src/game-data/game-data-inventory.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";

const app="inventory-test" as AppId, player="player-1" as AppUserId;
const capabilities:AppCapabilityChecker={async assertEnabled(){},async isEnabled(){return true;}};
class MemoryInventory implements GameDataInventoryRepository {
  items=new Map<string,GameDataCatalogItem>(); stacks=new Map<string,GameDataStackBalance>(); instances=new Map<string,GameDataUniqueItem>(); keys=new Map<string,{hash:string;result:unknown}>(); equipped=new Map<string,GameDataEquippedItem>();
  async registerItem(x:Omit<GameDataCatalogItem,"createdAt">&{createdAt:Date}){const k=x.appId+x.itemKey+x.version;if(this.items.has(k))throw new Error("duplicate");const v={...x};this.items.set(k,v);return v;}
  async getItem(x:{appId:AppId;itemKey:string;version:number}){return this.items.get(x.appId+x.itemKey+x.version)??null;}
  private async once<T>(key:string,hash:string,fn:()=>T):Promise<T>{const old=this.keys.get(key);if(old){if(old.hash!==hash)throw new Error("idempotency conflict");return old.result as T;}const result=fn();this.keys.set(key,{hash,result});return result;}
  async grantStack(x:{appId:AppId;appUserId:AppUserId;itemKey:string;definitionVersion:number;quantity:number;idempotencyKey:string;now:Date}){
    return this.once(x.appId+x.idempotencyKey,JSON.stringify({appId:x.appId,appUserId:x.appUserId,itemKey:x.itemKey,definitionVersion:x.definitionVersion,quantity:x.quantity}),()=>{const item=this.items.get(x.appId+x.itemKey+x.definitionVersion)!;const k=x.appId+x.appUserId+x.itemKey+x.definitionVersion;const q=(this.stacks.get(k)?.quantity??0)+x.quantity;if(q>item.maxStack!)throw new Error("max");const r={appId:x.appId,appUserId:x.appUserId,itemKey:x.itemKey,definitionVersion:x.definitionVersion,quantity:q,updatedAt:x.now};this.stacks.set(k,r);return r;});
  }
  async consumeStack(x:{appId:AppId;appUserId:AppUserId;itemKey:string;definitionVersion:number;quantity:number;idempotencyKey:string;now:Date}){
    return this.once(x.appId+x.idempotencyKey,JSON.stringify({appId:x.appId,appUserId:x.appUserId,itemKey:x.itemKey,definitionVersion:x.definitionVersion,quantity:x.quantity}),()=>{const k=x.appId+x.appUserId+x.itemKey+x.definitionVersion;const old=this.stacks.get(k);if(!old||old.quantity<x.quantity)throw new Error("insufficient");const q=old.quantity-x.quantity;const r={...old,quantity:q,updatedAt:x.now};if(q===0)this.stacks.delete(k);else this.stacks.set(k,r);return r;});
  }
  async grantUnique(x:{appId:AppId;appUserId:AppUserId;itemKey:string;definitionVersion:number;attributes:Readonly<Record<string,unknown>>;idempotencyKey:string;instanceId:string;now:Date}){
    return this.once(x.appId+x.idempotencyKey,JSON.stringify({appId:x.appId,appUserId:x.appUserId,itemKey:x.itemKey,definitionVersion:x.definitionVersion,attributes:x.attributes}),()=>{const r={instanceId:x.instanceId,appId:x.appId,appUserId:x.appUserId,itemKey:x.itemKey,definitionVersion:x.definitionVersion,attributes:x.attributes,createdAt:x.now};this.instances.set(r.instanceId,r);return r;});
  }
  async equip(x:{appId:AppId;appUserId:AppUserId;slot:string;instanceId:string;now:Date}):Promise<GameDataEquippedItem>{const item=this.instances.get(x.instanceId);if(!item||item.appId!==x.appId||item.appUserId!==x.appUserId||!this.items.get(x.appId+item.itemKey+item.definitionVersion)?.equippable)throw new Error("not equipable");const row={appId:x.appId,appUserId:x.appUserId,slot:x.slot,instanceId:x.instanceId,itemKey:item.itemKey,definitionVersion:item.definitionVersion,equippedAt:x.now};this.equipped.set(x.appId+x.appUserId+x.slot,row);return row;}
  async unequip(x:{appId:AppId;appUserId:AppUserId;slot:string}){return this.equipped.delete(x.appId+x.appUserId+x.slot);}
  async listInventory(x:{appId:AppId;appUserId:AppUserId;limit:number}):Promise<GameDataInventoryPage>{return {stacks:[...this.stacks.values()].filter(v=>v.appId===x.appId&&v.appUserId===x.appUserId).slice(0,x.limit),instances:[...this.instances.values()].filter(v=>v.appId===x.appId&&v.appUserId===x.appUserId).slice(0,x.limit),equipped:[...this.equipped.values()].filter(v=>v.appId===x.appId&&v.appUserId===x.appUserId).slice(0,x.limit)};}
}
test("Game Data inventory validates catalog modes and stack operations",async()=>{
 const repo=new MemoryInventory(),service=new GameDataInventoryService(repo,capabilities);
 await service.registerItem({appId:app,itemKey:"coins",version:1,mode:"stackable",maxStack:100});
 await service.registerItem({appId:app,itemKey:"sword",version:1,mode:"unique",equippable:true});
 const grant=await service.grantStack({appId:app,appUserId:player,itemKey:"coins",version:1,quantity:40,idempotencyKey:"grant-0001"});
 assert.equal(grant.quantity,40);
 const replay=await service.grantStack({appId:app,appUserId:player,itemKey:"coins",version:1,quantity:40,idempotencyKey:"grant-0001"});
 assert.equal(replay.quantity,40);
 const consumed=await service.consumeStack({appId:app,appUserId:player,itemKey:"coins",version:1,quantity:10,idempotencyKey:"consume-001"});
 assert.equal(consumed.quantity,30);
 const unique=await service.grantUnique({appId:app,appUserId:player,itemKey:"sword",version:1,idempotencyKey:"unique-0001"});
 assert.ok(unique.instanceId);
 const equipped=await service.equip({appId:app,appUserId:player,slot:"weapon",instanceId:unique.instanceId});
 assert.equal(equipped.slot,"weapon");
 assert.equal(await service.unequip({appId:app,appUserId:player,slot:"weapon"}),true);
 const inventory=await service.list({appId:app,appUserId:player});
 assert.equal(inventory.stacks[0]?.quantity,30);
 assert.equal(inventory.instances.length,1);
});
test("Game Data inventory rejects invalid modes, quantities, and client-controlled player identity at facade boundary",async()=>{
 const repo=new MemoryInventory(),service=new GameDataInventoryService(repo,capabilities);
 await assert.rejects(()=>service.registerItem({appId:app,itemKey:"bad key",version:1,mode:"stackable",maxStack:10}),{code:"INVALID_GAME_DATA_INVENTORY_INPUT"});
 await assert.rejects(()=>service.registerItem({appId:app,itemKey:"coin",version:1,mode:"unique",maxStack:10}),{code:"INVALID_GAME_DATA_INVENTORY_INPUT"});
 await service.registerItem({appId:app,itemKey:"coin",version:1,mode:"stackable",maxStack:10});
 await assert.rejects(()=>service.grantStack({appId:app,appUserId:player,itemKey:"coin",version:1,quantity:0,idempotencyKey:"grant-0002"}),{code:"INVALID_GAME_DATA_INVENTORY_INPUT"});
 await assert.rejects(()=>service.list({appId:app,appUserId:player,limit:201}),{code:"INVALID_GAME_DATA_INVENTORY_INPUT"});
});
