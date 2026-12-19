import {randomUUID} from "node:crypto";
import type {AppId,AppUserId} from "../identity/identity.types.js";
import type {AppCapabilityChecker} from "../app-capabilities/app-capabilities.types.js";
import type {GameLiveOperationsRepository,GameEventOperations,GameEventParticipation,GameEventOperationRecord} from "./game-live-operations.types.js";
import {InvalidGameLiveOperationsInputError} from "./game-live-operations.types.js";
const CODE=/^[a-z][a-z0-9._-]{0,63}$/;
function validDate(v:Date):boolean{return v instanceof Date&&Number.isFinite(v.getTime());}
/** Trusted-host operational controls. Never expose this service to tenant-facing clients. */
export class GameLiveOperationsService {
 constructor(private readonly repo:GameLiveOperationsRepository,private readonly capabilities:AppCapabilityChecker,private readonly now:()=>Date=()=>new Date()){}
 async get(input:{appId:AppId;seasonCode:string;eventCode:string}):Promise<GameEventOperations>{this.validateRef(input);await this.capabilities.assertEnabled(input.appId,"gameData");return this.repo.getOperations(input);}
 async setEnabled(input:{appId:AppId;seasonCode:string;eventCode:string;actorId:string;enabled:boolean}):Promise<GameEventOperations>{
  this.validateActor(input);if(typeof input.enabled!=="boolean")throw new InvalidGameLiveOperationsInputError();await this.capabilities.assertEnabled(input.appId,"gameData");
  return this.repo.setEnabled({...input,now:this.clock()});
 }
 async cancel(input:{appId:AppId;seasonCode:string;eventCode:string;actorId:string;reason:string}):Promise<GameEventOperations>{
  this.validateActor(input);if(typeof input.reason!=="string"||!input.reason.trim()||input.reason.trim().length>500)throw new InvalidGameLiveOperationsInputError("Cancellation reason must contain 1–500 characters.");
  await this.capabilities.assertEnabled(input.appId,"gameData");return this.repo.cancel({...input,reason:input.reason.trim(),now:this.clock()});
 }
 async setLimits(input:{appId:AppId;seasonCode:string;eventCode:string;actorId:string;capacity:number|null;maxParticipationsPerPlayer:number}):Promise<GameEventOperations>{
  this.validateActor(input);if(!(input.capacity===null||(Number.isSafeInteger(input.capacity)&&input.capacity>=1&&input.capacity<=10000000))||!Number.isSafeInteger(input.maxParticipationsPerPlayer)||input.maxParticipationsPerPlayer<1||input.maxParticipationsPerPlayer>1000)throw new InvalidGameLiveOperationsInputError("Capacity must be null or 1–10,000,000; per-player participation limit must be 1–1,000.");
  await this.capabilities.assertEnabled(input.appId,"gameData");return this.repo.setLimits({...input,now:this.clock()});
 }
 async join(input:{appId:AppId;seasonCode:string;eventCode:string;appUserId:AppUserId}):Promise<GameEventParticipation>{
  this.validateRef(input);if(!input.appUserId)throw new InvalidGameLiveOperationsInputError();await this.capabilities.assertEnabled(input.appId,"gameData");return this.repo.join({...input,now:this.clock()});
 }
 async leave(input:{appId:AppId;seasonCode:string;eventCode:string;appUserId:AppUserId}):Promise<boolean>{
  this.validateRef(input);if(!input.appUserId)throw new InvalidGameLiveOperationsInputError();await this.capabilities.assertEnabled(input.appId,"gameData");return this.repo.leave({...input,now:this.clock()});
 }
 async participants(input:{appId:AppId;seasonCode:string;eventCode:string;limit?:number}):Promise<readonly GameEventParticipation[]>{
  this.validateRef(input);const limit=input.limit??50;if(!Number.isInteger(limit)||limit<1||limit>100)throw new InvalidGameLiveOperationsInputError("Participant page limit must be 1–100.");
  await this.capabilities.assertEnabled(input.appId,"gameData");return this.repo.listParticipants({...input,limit});
 }
 async history(input:{appId:AppId;seasonCode:string;eventCode:string;before?:Date|null;limit?:number}):Promise<readonly GameEventOperationRecord[]>{
  this.validateRef(input);const limit=input.limit??50;if(!Number.isInteger(limit)||limit<1||limit>100||input.before!==undefined&&input.before!==null&&!validDate(input.before))throw new InvalidGameLiveOperationsInputError("History limit must be 1–100 and before must be a valid date.");
  await this.capabilities.assertEnabled(input.appId,"gameData");return this.repo.history({...input,limit});
 }
 private validateRef(x:{appId:AppId;seasonCode:string;eventCode:string}):void{if(!x.appId||!CODE.test(x.seasonCode)||!CODE.test(x.eventCode))throw new InvalidGameLiveOperationsInputError();}
 private validateActor(x:{appId:AppId;seasonCode:string;eventCode:string;actorId:string}):void{this.validateRef(x);if(typeof x.actorId!=="string"||!x.actorId.trim()||x.actorId.length>128)throw new InvalidGameLiveOperationsInputError("A trusted operator actorId is required.");}
 private clock():Date{const n=this.now();if(!validDate(n))throw new TypeError("Game live-operations clock must return a valid Date.");return new Date(n);}
}
