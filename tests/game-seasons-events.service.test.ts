import test from "node:test";
import assert from "node:assert/strict";
import {GameSeasonsEventsService} from "../src/game-data/game-seasons-events.service.js";
import type {GameSeasonsEventsRepository,GameSeason,GameSeasonEvent,GameEventScoreEvent,GameEventScore,GameLeaderboardEntry} from "../src/game-data/game-seasons-events.types.js";
import type {AppCapabilityChecker} from "../src/app-capabilities/app-capabilities.types.js";
import type {AppId,AppUserId} from "../src/identity/identity.types.js";
const appId="season-unit" as AppId,player="player-one" as AppUserId;
const now=new Date("2026-01-15T12:00:00.000Z");
class MemoryRepo implements GameSeasonsEventsRepository{
 season:GameSeason|null=null;event:GameSeasonEvent|null=null;score=0;events=new Map<string,GameEventScoreEvent & {requestHash:string}>();
 async registerSeason(x:{appId:AppId;seasonCode:string;title:string;timezone:string;startsAt:Date;endsAt:Date;createdAt:Date}):Promise<GameSeason>{this.season={...x,status:x.startsAt>now?"scheduled":x.endsAt>now?"active":"completed"};return this.season;}
 async getSeason():Promise<GameSeason>{if(!this.season)throw Error("missing season");return this.season;}
 async registerEvent(x:{appId:AppId;eventId:string;seasonCode:string;eventCode:string;title:string;startsAt:Date;endsAt:Date;createdAt:Date}):Promise<GameSeasonEvent>{this.event={...x,status:x.startsAt>now?"scheduled":x.endsAt>now?"active":"completed"};return this.event;}
 async getEvent():Promise<GameSeasonEvent>{if(!this.event)throw Error("missing event");return this.event;}
 async recordScore(x:{appId:AppId;eventId:string;appUserId:AppUserId;scoreEventId:string;points:string;idempotencyKey:string;requestHash:string;now:Date}):Promise<{event:GameEventScoreEvent;score:GameEventScore}>{
  const prior=this.events.get(x.idempotencyKey);
  if(prior&&prior.requestHash!==x.requestHash)throw Error("idempotency conflict");
  const event=prior??{appId:x.appId,scoreEventId:x.scoreEventId,eventId:x.eventId,eventCode:"launch",seasonCode:"winter",appUserId:x.appUserId,points:x.points,idempotencyKey:x.idempotencyKey,requestHash:x.requestHash,createdAt:x.now};
  if(!prior){this.events.set(x.idempotencyKey,event);this.score+=Number(x.points);}
  return{event,score:{appId:x.appId,eventId:x.eventId,eventCode:"launch",seasonCode:"winter",appUserId:x.appUserId,score:String(this.score),updatedAt:x.now}};
 }
 async getEventLeaderboard():Promise<readonly GameLeaderboardEntry[]>{return[{appUserId:player,score:String(this.score),rank:1}];}
 async getSeasonLeaderboard():Promise<readonly GameLeaderboardEntry[]>{return[{appUserId:player,score:String(this.score),rank:1}];}
}
const caps:AppCapabilityChecker={async assertEnabled(){},async isEnabled(){return true;}};
test("season and event windows validate timezone and containment",async()=>{
 const repo=new MemoryRepo(),service=new GameSeasonsEventsService(repo,caps,()=>now);
 const season=await service.registerSeason({appId,seasonCode:"winter.2026",title:"Winter",timezone:"Europe/Berlin",startsAt:new Date("2026-01-01T00:00:00Z"),endsAt:new Date("2026-02-01T00:00:00Z")});
 assert.equal(season.status,"active");
 await assert.rejects(()=>service.registerSeason({appId,seasonCode:"bad.timezone",title:"Bad",timezone:"Mars/Olympus",startsAt:new Date("2026-01-01"),endsAt:new Date("2026-02-01")}));
 await assert.rejects(()=>service.registerEvent({appId,seasonCode:"winter.2026",eventCode:"outside",title:"Outside",startsAt:new Date("2025-12-31"),endsAt:new Date("2026-01-02")}));
 const event=await service.registerEvent({appId,seasonCode:"winter.2026",eventCode:"launch",title:"Launch",startsAt:new Date("2026-01-10"),endsAt:new Date("2026-01-20")});
 assert.equal(event.status,"active");
});
test("score events are idempotent and leaderboards are bounded",async()=>{
 const repo=new MemoryRepo(),service=new GameSeasonsEventsService(repo,caps,()=>now);
 await service.registerSeason({appId,seasonCode:"winter",title:"Winter",timezone:"UTC",startsAt:new Date("2026-01-01"),endsAt:new Date("2026-02-01")});
 await service.registerEvent({appId,seasonCode:"winter",eventCode:"launch",title:"Launch",startsAt:new Date("2026-01-10"),endsAt:new Date("2026-01-20")});
 const first=await service.recordScore({appId,appUserId:player,seasonCode:"winter",eventCode:"launch",points:"5",idempotencyKey:"score-event-0001"});
 const replay=await service.recordScore({appId,appUserId:player,seasonCode:"winter",eventCode:"launch",points:"5",idempotencyKey:"score-event-0001"});
 assert.equal(first.event.scoreEventId,replay.event.scoreEventId);assert.equal(replay.score.score,"5");
 assert.equal((await service.getEventLeaderboard({appId,seasonCode:"winter",eventCode:"launch"}))[0]?.score,"5");
 await assert.rejects(()=>service.getSeasonLeaderboard({appId,seasonCode:"winter",limit:101}));
 await assert.rejects(()=>service.recordScore({appId,appUserId:player,seasonCode:"winter",eventCode:"launch",points:"1.5",idempotencyKey:"score-event-0002"}));
});
