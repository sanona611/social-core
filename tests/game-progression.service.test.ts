import test from "node:test";
import assert from "node:assert/strict";
import { GameProgressionService } from "../src/game-data/game-progression.service.js";
import type { GameProgressionRepository, GameProgressionTrack, GamePlayerProgress, GameProgressionEvent } from "../src/game-data/game-progression.types.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const appId="progression-test" as AppId;
const player="progression-player" as AppUserId;
const caps:AppCapabilityChecker={async assertEnabled(){},async isEnabled(){return true;}};
class MemoryProgression implements GameProgressionRepository {
  track:GameProgressionTrack|null=null;
  events=new Map<string,GameProgressionEvent>();
  total=0n;
  async registerTrack(x:Omit<GameProgressionTrack,"createdAt">&{now:Date}):Promise<GameProgressionTrack>{
    if(this.track)throw new Error("duplicate");
    this.track={...x,createdAt:x.now};return this.track;
  }
  async getTrack(x:{appId:AppId;trackCode:string}):Promise<GameProgressionTrack>{
    if(!this.track||this.track.appId!==x.appId||this.track.trackCode!==x.trackCode)throw new Error("missing");
    return this.track;
  }
  async award(x:{appId:AppId;trackCode:string;appUserId:AppUserId;amountXp:string;idempotencyKey:string;requestHash:string;metadata:Readonly<Record<string,unknown>>;eventId:string;now:Date}):Promise<GameProgressionEvent>{
    const key=x.appId+":"+x.trackCode+":"+x.idempotencyKey;
    const prior=this.events.get(key);
    if(prior){return prior;}
    const event:GameProgressionEvent={appId:x.appId,eventId:x.eventId,trackCode:x.trackCode,appUserId:x.appUserId,amountXp:x.amountXp,idempotencyKey:x.idempotencyKey,metadata:x.metadata,createdAt:x.now};
    this.events.set(key,event);this.total+=BigInt(x.amountXp);return event;
  }
  async getProgress(x:{appId:AppId;trackCode:string;appUserId:AppUserId}):Promise<GamePlayerProgress>{
    const thresholds=this.track!.levelThresholds.map(BigInt);
    const total=this.total;
    let level=1;for(let i=0;i<thresholds.length;i++)if(thresholds[i]!<=total)level=i+1;
    const current=thresholds[level-1]!;
    const next=thresholds[level]??null;
    return {appId:x.appId,trackCode:x.trackCode,appUserId:x.appUserId,totalXp:total.toString(),level,xpIntoLevel:(total-current).toString(),xpToNextLevel:next===null?null:(next-total).toString(),updatedAt:new Date()};
  }
  async history():Promise<readonly GameProgressionEvent[]>{return [...this.events.values()];}
}

test("progression validates immutable level thresholds and calculates XP awards",async()=>{
 const repo=new MemoryProgression();
 const service=new GameProgressionService(repo,caps,()=>new Date("2026-01-01T00:00:00Z"));
 await assert.rejects(()=>service.registerTrack({appId,trackCode:"bad",levelThresholds:["0","100","90"],description:"Bad"}));
 await assert.rejects(()=>service.registerTrack({appId,trackCode:"bad",levelThresholds:["1","100"],description:"Bad"}));
 await service.registerTrack({appId,trackCode:"account.level",levelThresholds:["0","100","250"],description:"Account level"});
 const first=await service.award({appId,trackCode:"account.level",appUserId:player,amountXp:"60",idempotencyKey:"event-player-0001"});
 assert.equal(first.progress.totalXp,"60");
 assert.equal(first.progress.level,1);
 assert.equal(first.progress.xpToNextLevel,"40");
 const second=await service.award({appId,trackCode:"account.level",appUserId:player,amountXp:"40",idempotencyKey:"event-player-0002"});
 assert.equal(second.progress.level,2);
 assert.equal(second.progress.xpIntoLevel,"0");
 assert.equal(second.progress.xpToNextLevel,"150");
 const third=await service.award({appId,trackCode:"account.level",appUserId:player,amountXp:"200",idempotencyKey:"event-player-0003"});
 assert.equal(third.progress.level,3);
 assert.equal(third.progress.xpToNextLevel,null);
});

test("progression rejects invalid XP, metadata, idempotency keys and track codes",async()=>{
 const service=new GameProgressionService(new MemoryProgression(),caps);
 await assert.rejects(()=>service.registerTrack({appId,trackCode:"Bad Code",levelThresholds:["0"],description:"Bad"}));
 await assert.rejects(()=>service.registerTrack({appId,trackCode:"ok",levelThresholds:["0","0"],description:"Bad"}));
 await assert.rejects(()=>service.award({appId,trackCode:"ok",appUserId:player,amountXp:"0",idempotencyKey:"event-player-0001"}));
 await assert.rejects(()=>service.award({appId,trackCode:"ok",appUserId:player,amountXp:"1",idempotencyKey:"short"}));
 await assert.rejects(()=>service.award({appId,trackCode:"ok",appUserId:player,amountXp:"1",idempotencyKey:"event-player-0001",metadata:[] as unknown as Record<string,unknown>}));
});
