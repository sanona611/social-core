import test from "node:test";
import assert from "node:assert/strict";
import { GameAchievementService } from "../src/game-data/game-achievement.service.js";
import type { GameAchievementRepository, GameAchievementDefinition, GameAchievementUnlock } from "../src/game-data/game-achievement.types.js";
import type { GameProgressionService } from "../src/game-data/game-progression.service.js";
import type { GameRewardService } from "../src/game-data/game-reward.service.js";
import type { GameRewardGrant } from "../src/game-data/game-reward.types.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const appId="achievement-test" as AppId;
const player="achievement-player" as AppUserId;
const caps:AppCapabilityChecker={async assertEnabled(){},async isEnabled(){return true;}};

class MemoryAchievements implements GameAchievementRepository {
  definition:GameAchievementDefinition|null=null;
  unlockRecord:GameAchievementUnlock|null=null;
  async register(x:Omit<GameAchievementDefinition,"createdAt">&{now:Date}):Promise<GameAchievementDefinition>{
    this.definition={...x,createdAt:x.now};return this.definition;
  }
  async get():Promise<GameAchievementDefinition>{if(!this.definition)throw new Error("missing");return this.definition;}
  async unlock(x:{appId:AppId;achievementCode:string;appUserId:AppUserId;idempotencyKey:string;requestHash:string;metadata:Readonly<Record<string,unknown>>;unlockId:string;now:Date}):Promise<GameAchievementUnlock>{
    if(this.unlockRecord && this.unlockRecord.idempotencyKey!==x.idempotencyKey)throw new Error("duplicate");
    this.unlockRecord??={appId:x.appId,achievementCode:x.achievementCode,appUserId:x.appUserId,idempotencyKey:x.idempotencyKey,metadata:x.metadata,unlockId:x.unlockId,createdAt:x.now};
    return this.unlockRecord;
  }
  async getUnlock():Promise<GameAchievementUnlock|null>{return this.unlockRecord;}
}

test("achievement unlock enforces progression and uses configured reward",async()=>{
  const repo=new MemoryAchievements();
  const progression={getTrack:async()=>({}),getProgress:async()=>({totalXp:"120"})} as unknown as GameProgressionService;
  let rewardCalls=0;
  const rewardGrant:GameRewardGrant={appId,grantId:"grant-1",rewardCode:"victory.bonus",appUserId:player,currencyCode:"COIN",amountMinor:"25",ledgerId:"ledger-1",idempotencyKey:"reward-key",createdAt:new Date()};
  const rewards={get:async()=>({}),grant:async(x:{idempotencyKey:string})=>{rewardCalls++;assert.match(x.idempotencyKey,/^achievement:/);return {grant:rewardGrant,ledger:{} as never};}} as unknown as GameRewardService;
  const service=new GameAchievementService(repo,progression,rewards,caps);
  await service.register({appId,achievementCode:"first.victory",description:"First victory",progressionTrackCode:"account.level",minimumTotalXp:"100",rewardCode:"victory.bonus"});
  const result=await service.unlock({appId,appUserId:player,achievementCode:"first.victory",idempotencyKey:"first-victory-event-001"});
  assert.equal(result.unlock.achievementCode,"first.victory");
  assert.equal(result.reward?.amountMinor,"25");
  assert.equal(rewardCalls,1);
});

test("achievement unlock rejects unmet progression and forged metadata",async()=>{
  const repo=new MemoryAchievements();
  const progression={getTrack:async()=>({}),getProgress:async()=>({totalXp:"9"})} as unknown as GameProgressionService;
  const service=new GameAchievementService(repo,progression,{} as GameRewardService,caps);
  await service.register({appId,achievementCode:"level.ten",description:"Reach level ten",progressionTrackCode:"account.level",minimumTotalXp:"10"});
  await assert.rejects(()=>service.unlock({appId,appUserId:player,achievementCode:"level.ten",idempotencyKey:"achievement-event-001"}),/requirement has not been met/);
  await assert.rejects(()=>service.unlock({appId,appUserId:player,achievementCode:"level.ten",idempotencyKey:"achievement-event-001",metadata:{_rewardCode:"forged"}}));
});

test("achievement definitions reject incomplete progression requirements",async()=>{
  const service=new GameAchievementService(new MemoryAchievements(),{} as GameProgressionService,{} as GameRewardService,caps);
  await assert.rejects(()=>service.register({appId,achievementCode:"invalid.track",description:"Invalid",progressionTrackCode:"account.level"}));
  await assert.rejects(()=>service.register({appId,achievementCode:"invalid.xp",description:"Invalid",minimumTotalXp:"-1"}));
});
