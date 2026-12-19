import {createHash,randomUUID} from "node:crypto";
import type {AppId,AppUserId} from "../identity/identity.types.js";
import type {AppCapabilityChecker} from "../app-capabilities/app-capabilities.types.js";
import type {GameSeasonsEventsRepository,GameSeason,GameSeasonEvent,GameEventScoreEvent,GameEventScore,GameLeaderboardEntry} from "./game-seasons-events.types.js";
import {InvalidGameSeasonEventInputError} from "./game-seasons-events.types.js";

const CODE=/^[a-z][a-z0-9._-]{0,63}$/;
const KEY=/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const POINTS=/^[1-9][0-9]{0,37}$/;
function validDate(value:Date):boolean{return value instanceof Date&&Number.isFinite(value.getTime());}
function status(startsAt:Date,endsAt:Date,now:Date):"scheduled"|"active"|"completed"{
 return now<startsAt?"scheduled":now<endsAt?"active":"completed";
}
export class GameSeasonsEventsService {
 constructor(private readonly repo:GameSeasonsEventsRepository,private readonly capabilities:AppCapabilityChecker,private readonly now:()=>Date=()=>new Date()){}
 async registerSeason(input:{appId:AppId;seasonCode:string;title:string;timezone:string;startsAt:Date;endsAt:Date}):Promise<GameSeason>{
  if(!input.appId||!CODE.test(input.seasonCode)||typeof input.title!=="string"||!input.title.trim()||input.title.length>160
   ||typeof input.timezone!=="string"||input.timezone.length>64||!validDate(input.startsAt)||!validDate(input.endsAt)||input.endsAt<=input.startsAt)
   throw new InvalidGameSeasonEventInputError();
  try{new Intl.DateTimeFormat("en-US",{timeZone:input.timezone});}catch{throw new InvalidGameSeasonEventInputError("Season timezone must be a valid IANA timezone.");}
  await this.capabilities.assertEnabled(input.appId,"gameData");
  return this.repo.registerSeason({...input,title:input.title.trim(),createdAt:this.clock()});
 }
 async getSeason(input:{appId:AppId;seasonCode:string}):Promise<GameSeason>{
  if(!input.appId||!CODE.test(input.seasonCode))throw new InvalidGameSeasonEventInputError();
  await this.capabilities.assertEnabled(input.appId,"gameData");
  return this.repo.getSeason({...input,now:this.clock()});
 }
 async registerEvent(input:{appId:AppId;seasonCode:string;eventCode:string;title:string;startsAt:Date;endsAt:Date}):Promise<GameSeasonEvent>{
  if(!input.appId||!CODE.test(input.seasonCode)||!CODE.test(input.eventCode)||typeof input.title!=="string"||!input.title.trim()||input.title.length>160
   ||!validDate(input.startsAt)||!validDate(input.endsAt)||input.endsAt<=input.startsAt)
   throw new InvalidGameSeasonEventInputError();
  await this.capabilities.assertEnabled(input.appId,"gameData");
  const season=await this.repo.getSeason({appId:input.appId,seasonCode:input.seasonCode,now:this.clock()});
  if(input.startsAt<season.startsAt||input.endsAt>season.endsAt)throw new InvalidGameSeasonEventInputError("Event window must be contained in its season.");
  return this.repo.registerEvent({...input,title:input.title.trim(),eventId:randomUUID(),createdAt:this.clock()});
 }
 async getEvent(input:{appId:AppId;seasonCode:string;eventCode:string}):Promise<GameSeasonEvent>{
  if(!input.appId||!CODE.test(input.seasonCode)||!CODE.test(input.eventCode))throw new InvalidGameSeasonEventInputError();
  await this.capabilities.assertEnabled(input.appId,"gameData");
  return this.repo.getEvent({...input,now:this.clock()});
 }
 async recordScore(input:{appId:AppId;appUserId:AppUserId;seasonCode:string;eventCode:string;points:string;idempotencyKey:string}):Promise<{event:GameEventScoreEvent;score:GameEventScore}>{
  if(!input.appId||!input.appUserId||!CODE.test(input.seasonCode)||!CODE.test(input.eventCode)||!POINTS.test(input.points)||!KEY.test(input.idempotencyKey))
   throw new InvalidGameSeasonEventInputError();
  await this.capabilities.assertEnabled(input.appId,"gameData");
  const event=await this.repo.getEvent({appId:input.appId,seasonCode:input.seasonCode,eventCode:input.eventCode,now:this.clock()});
  if(event.status!=="active")throw new InvalidGameSeasonEventInputError("Scores can only be recorded while the event is active.");
  const requestHash=createHash("sha256").update(JSON.stringify({appId:input.appId,eventId:event.eventId,appUserId:input.appUserId,points:input.points})).digest("hex");
  return this.repo.recordScore({appId:input.appId,eventId:event.eventId,appUserId:input.appUserId,scoreEventId:randomUUID(),points:input.points,idempotencyKey:input.idempotencyKey,requestHash,now:this.clock()});
 }
 async getEventLeaderboard(input:{appId:AppId;seasonCode:string;eventCode:string;limit?:number}):Promise<readonly GameLeaderboardEntry[]>{
  if(!input.appId||!CODE.test(input.seasonCode)||!CODE.test(input.eventCode))throw new InvalidGameSeasonEventInputError();
  const limit=input.limit??50;if(!Number.isInteger(limit)||limit<1||limit>100)throw new InvalidGameSeasonEventInputError("Leaderboard limit must be between 1 and 100.");
  await this.capabilities.assertEnabled(input.appId,"gameData");
  const event=await this.repo.getEvent({appId:input.appId,seasonCode:input.seasonCode,eventCode:input.eventCode,now:this.clock()});
  return this.repo.getEventLeaderboard({appId:input.appId,eventId:event.eventId,limit});
 }
 async getSeasonLeaderboard(input:{appId:AppId;seasonCode:string;limit?:number}):Promise<readonly GameLeaderboardEntry[]>{
  if(!input.appId||!CODE.test(input.seasonCode))throw new InvalidGameSeasonEventInputError();
  const limit=input.limit??50;if(!Number.isInteger(limit)||limit<1||limit>100)throw new InvalidGameSeasonEventInputError("Leaderboard limit must be between 1 and 100.");
  await this.capabilities.assertEnabled(input.appId,"gameData");
  await this.repo.getSeason({appId:input.appId,seasonCode:input.seasonCode,now:this.clock()});
  return this.repo.getSeasonLeaderboard({appId:input.appId,seasonCode:input.seasonCode,limit});
 }
 private clock():Date{const n=this.now();if(!validDate(n))throw new TypeError("Season/event clock must return a valid Date.");return new Date(n);}
}
