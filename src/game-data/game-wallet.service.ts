import { createHash, randomUUID } from "node:crypto";
import type { AppId,AppUserId } from "../identity/identity.types.js";
import type { AppCapabilityChecker } from "../app-capabilities/app-capabilities.types.js";
import type { GameWalletRepository,GameWalletCurrency,GameWalletBalance,GameWalletLedgerEntry } from "./game-wallet.types.js";
import { InvalidGameWalletInputError } from "./game-wallet.types.js";
const CODE=/^[A-Z][A-Z0-9_]{0,15}$/;
const KEY=/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const AMOUNT=/^[1-9][0-9]{0,37}$/;
/** Internal capability; intentionally absent from the package's public barrel exports. */
export const GAME_REWARD_CREDIT_TOKEN: unique symbol = Symbol("game-reward-credit");
function metadataOk(v:unknown,allowRewardCode=false):v is Readonly<Record<string,unknown>> { if(!v||typeof v!=="object"||Array.isArray(v)||(!allowRewardCode&&Object.prototype.hasOwnProperty.call(v,"_rewardCode")))return false;try{return Buffer.byteLength(JSON.stringify(v))<=4096;}catch{return false;} }
export class GameWalletService {
 constructor(private readonly repo:GameWalletRepository,private readonly caps:AppCapabilityChecker,private readonly now:()=>Date=()=>new Date()){}
 async registerCurrency(x:{appId:AppId;code:string;decimalPlaces:number;displayName:string}):Promise<GameWalletCurrency>{
  if(!x.appId||!CODE.test(x.code)||!Number.isInteger(x.decimalPlaces)||x.decimalPlaces<0||x.decimalPlaces>6||typeof x.displayName!=="string"||!x.displayName.trim()||x.displayName.length>64)throw new InvalidGameWalletInputError("Invalid currency definition.");
  await this.caps.assertEnabled(x.appId,"gameData");return this.repo.registerCurrency({...x,now:this.clock()});
 }
 async provisionSystemAccount(x:{appId:AppId;currencyCode:string;accountKey:string}):Promise<string>{
  this.validateCurrency(x.appId,x.currencyCode);if(!/^[a-z][a-z0-9._-]{0,63}$/.test(x.accountKey))throw new InvalidGameWalletInputError("Invalid system account key.");
  await this.caps.assertEnabled(x.appId,"gameData");return this.repo.provisionSystemAccount({...x,accountId:randomUUID()});
 }
 async credit(x:{appId:AppId;appUserId:AppUserId;currencyCode:string;amountMinor:string;idempotencyKey:string;systemAccountKey:string;metadata?:Readonly<Record<string,unknown>>}):Promise<GameWalletLedgerEntry>{
  return this.creditInternal(x,false);
 }
 async creditReward(x:{appId:AppId;appUserId:AppUserId;currencyCode:string;amountMinor:string;idempotencyKey:string;systemAccountKey:string;metadata?:Readonly<Record<string,unknown>>},token:typeof GAME_REWARD_CREDIT_TOKEN):Promise<GameWalletLedgerEntry>{
  if(token!==GAME_REWARD_CREDIT_TOKEN)throw new InvalidGameWalletInputError("Reserved reward credit path.");
  return this.creditInternal(x,true);
 }
 private async creditInternal(x:{appId:AppId;appUserId:AppUserId;currencyCode:string;amountMinor:string;idempotencyKey:string;systemAccountKey:string;metadata?:Readonly<Record<string,unknown>>},allowRewardCode:boolean):Promise<GameWalletLedgerEntry>{
  this.validateMove(x,allowRewardCode);await this.caps.assertEnabled(x.appId,"gameData");const sys=await this.system(x.appId,x.currencyCode,x.systemAccountKey);
  const player=await this.playerAccount(x.appId,x.appUserId,x.currencyCode);return this.move({...x,kind:"credit",source:sys,destination:player});
 }
 async debit(x:{appId:AppId;appUserId:AppUserId;currencyCode:string;amountMinor:string;idempotencyKey:string;systemAccountKey:string;metadata?:Readonly<Record<string,unknown>>}):Promise<GameWalletLedgerEntry>{
  this.validateMove(x);await this.caps.assertEnabled(x.appId,"gameData");const sys=await this.system(x.appId,x.currencyCode,x.systemAccountKey);
  const player=await this.playerAccount(x.appId,x.appUserId,x.currencyCode);return this.move({...x,kind:"debit",source:player,destination:sys});
 }
 async transfer(x:{appId:AppId;fromUserId:AppUserId;toUserId:AppUserId;currencyCode:string;amountMinor:string;idempotencyKey:string;metadata?:Readonly<Record<string,unknown>>}):Promise<GameWalletLedgerEntry>{
  this.validateMove(x);if(!x.fromUserId||!x.toUserId||x.fromUserId===x.toUserId)throw new InvalidGameWalletInputError("Transfer requires two different players.");
  await this.caps.assertEnabled(x.appId,"gameData");const [source,destination]=await Promise.all([this.playerAccount(x.appId,x.fromUserId,x.currencyCode),this.playerAccount(x.appId,x.toUserId,x.currencyCode)]);
  return this.move({...x,kind:"transfer",source,destination});
 }
 async balance(x:{appId:AppId;appUserId:AppUserId;currencyCode:string}):Promise<GameWalletBalance>{this.validateCurrency(x.appId,x.currencyCode);if(!x.appUserId)throw new InvalidGameWalletInputError("Player is required.");await this.caps.assertEnabled(x.appId,"gameData");return this.repo.balance(x);}
 async history(x:{appId:AppId;appUserId:AppUserId;currencyCode:string;limit?:number}):Promise<readonly GameWalletLedgerEntry[]>{this.validateCurrency(x.appId,x.currencyCode);const limit=x.limit??50;if(!x.appUserId||!Number.isInteger(limit)||limit<1||limit>100)throw new InvalidGameWalletInputError("Invalid history request.");await this.caps.assertEnabled(x.appId,"gameData");return this.repo.history({...x,limit});}
 private async playerAccount(appId:AppId,user:AppUserId,code:string){return this.repo.provisionPlayerAccount?this.repo.provisionPlayerAccount({appId,appUserId:user,currencyCode:code,accountId:randomUUID()}):Promise.reject(new Error("Wallet repository does not support player accounts."));}
 private async system(appId:AppId,code:string,key:string){return this.repo.getSystemAccount?this.repo.getSystemAccount({appId,currencyCode:code,accountKey:key}):Promise.reject(new Error("Wallet repository does not support system accounts."));}
 private move(x:any){const payload={appId:x.appId,currencyCode:x.currencyCode,kind:x.kind,source:x.source,destination:x.destination,amountMinor:x.amountMinor,metadata:x.metadata??{}};return this.repo.move({appId:x.appId,currencyCode:x.currencyCode,sourceAccountId:x.source,destinationAccountId:x.destination,amountMinor:x.amountMinor,kind:x.kind,idempotencyKey:x.idempotencyKey,requestHash:createHash("sha256").update(JSON.stringify(payload)).digest("hex"),metadata:x.metadata??{},ledgerId:randomUUID(),now:this.clock()});}
 private validateMove(x:any,allowRewardCode=false){this.validateCurrency(x.appId,x.currencyCode);if(!AMOUNT.test(x.amountMinor)||!KEY.test(x.idempotencyKey)||!metadataOk(x.metadata??{},allowRewardCode))throw new InvalidGameWalletInputError("Invalid amount, idempotency key, or metadata.");}
 private validateCurrency(appId:AppId,code:string){if(!appId||!CODE.test(code))throw new InvalidGameWalletInputError("Invalid app or currency code.");}
 private clock(){const d=this.now();if(!(d instanceof Date)||!Number.isFinite(d.getTime()))throw new TypeError("Wallet clock must return a valid Date.");return new Date(d);}
}