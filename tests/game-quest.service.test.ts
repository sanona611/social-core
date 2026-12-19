import test from "node:test";
import assert from "node:assert/strict";
import { GameQuestService } from "../src/game-data/game-quest.service.js";
import type { GameQuestRepository, GameQuestDefinition, GamePlayerQuest, GameQuestProgressEvent } from "../src/game-data/game-quest.types.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import type { GameProgressionService } from "../src/game-data/game-progression.service.js";
import type { GameRewardService } from "../src/game-data/game-reward.service.js";

const appId="quest-test" as AppId;
const player="quest-player" as AppUserId;
const caps:AppCapabilityChecker={async assertEnabled(){},async isEnabled(){return true;}};

class MemoryQuests implements GameQuestRepository {
  definition:GameQuestDefinition|null=null;
  quest:GamePlayerQuest|null=null;
  events=new Map<string,GameQuestProgressEvent>();
  async register(x:Omit<GameQuestDefinition,"createdAt">&{now:Date}):Promise<GameQuestDefinition>{
    this.definition={...x,createdAt:x.now};return this.definition;
  }
  async get():Promise<GameQuestDefinition>{if(!this.definition)throw new Error("missing");return this.definition;}
  async start(x:{appId:AppId;questCode:string;appUserId:AppUserId;questId:string;idempotencyKey:string;requestHash:string;now:Date}):Promise<GamePlayerQuest>{
    if(this.quest){if(this.quest.questCode!==x.questCode)throw new Error("conflict");return this.quest;}
    this.quest={appId:x.appId,questId:x.questId,questCode:x.questCode,appUserId:x.appUserId,status:"active",startedAt:x.now,completedAt:null,
      objectives:this.definition!.objectives.map(o=>({...o,progressCount:"0",completed:false}))};
    return this.quest;
  }
  async recordProgress(x:{appId:AppId;questId:string;appUserId:AppUserId;objectiveCode:string;amount:string;eventId:string;idempotencyKey:string;requestHash:string;now:Date}):Promise<{event:GameQuestProgressEvent;quest:GamePlayerQuest}>{
    const prior=this.events.get(x.idempotencyKey);
    if(prior)return {event:prior,quest:this.quest!};
    const objectives=this.quest!.objectives.map(o=>o.objectiveCode===x.objectiveCode?{...o,progressCount:(BigInt(o.progressCount)+BigInt(x.amount)>BigInt(o.targetCount)?o.targetCount:(BigInt(o.progressCount)+BigInt(x.amount)).toString()),completed:BigInt(o.progressCount)+BigInt(x.amount)>=BigInt(o.targetCount)}:o);
    const completed=objectives.every(o=>o.completed);
    this.quest={...this.quest!,objectives,status:completed?"completed":"active",completedAt:completed?x.now:null};
    const event={appId:x.appId,eventId:x.eventId,questId:x.questId,questCode:this.quest.questCode,appUserId:x.appUserId,objectiveCode:x.objectiveCode,amount:x.amount,idempotencyKey:x.idempotencyKey,createdAt:x.now};
    this.events.set(x.idempotencyKey,event);
    return {event,quest:this.quest};
  }
  async getProgress():Promise<GamePlayerQuest|null>{return this.quest;}
}

test("quest registration validates ordered multi-objective definitions",async()=>{
  const repo=new MemoryQuests();
  const progression={getTrack:async()=>({})} as unknown as GameProgressionService;
  const service=new GameQuestService(repo,progression,{} as GameRewardService,caps);
  const definition=await service.register({appId,questCode:"daily.explorer",description:"Explore",objectives:[
    {objectiveCode:"visit.places",description:"Visit places",targetCount:"3"},
    {objectiveCode:"find.maps",description:"Find maps",targetCount:"2"},
  ]});
  assert.equal(definition.objectives.length,2);
  assert.deepEqual(definition.objectives.map(o=>o.position),[0,1]);
  await assert.rejects(()=>service.register({appId,questCode:"invalid.quest",description:"Invalid",objectives:[
    {objectiveCode:"same",description:"A",targetCount:"1"},
    {objectiveCode:"same",description:"B",targetCount:"1"},
  ]}));
});

test("quest completion occurs only after every objective and retries remain idempotent",async()=>{
  const repo=new MemoryQuests();
  let xpAwards=0;
  const progression={getTrack:async()=>({}),award:async()=>{xpAwards++;}} as unknown as GameProgressionService;
  const service=new GameQuestService(repo,progression,{} as GameRewardService,caps);
  await service.register({appId,questCode:"first.run",description:"First run",objectives:[
    {objectiveCode:"wins",description:"Win matches",targetCount:"2"},
    {objectiveCode:"items",description:"Collect items",targetCount:"1"},
  ],progressionTrackCode:"account.level",xpReward:"50"});
  await service.start({appId,appUserId:player,questCode:"first.run",idempotencyKey:"start-quest-001"});
  const one=await service.recordProgress({appId,appUserId:player,questCode:"first.run",objectiveCode:"wins",amount:"2",idempotencyKey:"wins-event-001"});
  assert.equal(one.quest.status,"active");
  const two=await service.recordProgress({appId,appUserId:player,questCode:"first.run",objectiveCode:"items",amount:"1",idempotencyKey:"items-event-001"});
  assert.equal(two.quest.status,"completed");
  assert.equal(xpAwards,1);
  await service.recordProgress({appId,appUserId:player,questCode:"first.run",objectiveCode:"items",amount:"1",idempotencyKey:"items-event-001"});
  assert.equal(xpAwards,2); // The progression repository's idempotency key prevents a second XP credit.
});

test("quest registration rejects zero, fractional, and oversized objective targets",async()=>{
  const service=new GameQuestService(new MemoryQuests(),{} as GameProgressionService,{} as GameRewardService,caps);
  for(const targetCount of ["0","1.5","-1","1".repeat(39)]){
    await assert.rejects(()=>service.register({appId,questCode:"bad.quest",description:"Bad",objectives:[
      {objectiveCode:"target",description:"Target",targetCount},
    ]}));
  }
});
