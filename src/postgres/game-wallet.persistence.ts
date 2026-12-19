import type {Pool,PoolClient,QueryResultRow} from "pg";
import type {AppId,AppUserId} from "../identity/identity.types.js";
import type {GameWalletRepository,GameWalletCurrency,GameWalletBalance,GameWalletLedgerEntry} from "../game-data/game-wallet.types.js";
import {GameWalletConflictError} from "../game-data/game-wallet.types.js";
interface A extends QueryResultRow {account_id:string;balance_minor:string;updated_at:Date;account_type?:"player"|"system"}
interface L extends QueryResultRow {ledger_id:string;app_id:string;currency_code:string;operation_kind:"credit"|"debit"|"transfer";source_account_id:string;destination_account_id:string;amount_minor:string;created_at:Date}
export class PostgresGameWalletPersistence implements GameWalletRepository {
 constructor(private readonly pool:Pool){}
 async registerCurrency(x:{appId:AppId;code:string;decimalPlaces:number;displayName:string;now:Date}):Promise<GameWalletCurrency>{
  const r=await this.pool.query("INSERT INTO social_game_wallet_currencies(app_id,currency_code,decimal_places,display_name,created_at) VALUES($1,$2,$3,$4,$5) RETURNING app_id,currency_code,decimal_places,display_name,created_at",[x.appId,x.code,x.decimalPlaces,x.displayName,x.now]);
  const a=r.rows[0];return {appId:a.app_id as AppId,code:a.currency_code,decimalPlaces:a.decimal_places,displayName:a.display_name,createdAt:a.created_at};
 }
 async provisionSystemAccount(x:{appId:AppId;currencyCode:string;accountKey:string;accountId:string}):Promise<string>{
  const r=await this.pool.query<{account_id:string}>(`INSERT INTO social_game_wallet_accounts(account_id,app_id,currency_code,account_type,account_key) VALUES($1,$2,$3,'system',$4) ON CONFLICT(app_id,currency_code,account_type,account_key) DO UPDATE SET account_key=EXCLUDED.account_key RETURNING account_id`,[x.accountId,x.appId,x.currencyCode,x.accountKey]);return r.rows[0]!.account_id;
 }
 async provisionPlayerAccount(x:{appId:AppId;appUserId:AppUserId;currencyCode:string;accountId:string}):Promise<string>{
  const r=await this.pool.query<{account_id:string}>(`INSERT INTO social_game_wallet_accounts(account_id,app_id,currency_code,account_type,account_key,app_user_id) VALUES($1,$2,$3,'player',$4,$4) ON CONFLICT(app_id,currency_code,account_type,account_key) DO UPDATE SET account_key=EXCLUDED.account_key RETURNING account_id`,[x.accountId,x.appId,x.currencyCode,x.appUserId]);return r.rows[0]!.account_id;
 }
 async getSystemAccount(x:{appId:AppId;currencyCode:string;accountKey:string}):Promise<string>{const r=await this.pool.query<{account_id:string}>(`SELECT account_id FROM social_game_wallet_accounts WHERE app_id=$1 AND currency_code=$2 AND account_type='system' AND account_key=$3`,[x.appId,x.currencyCode,x.accountKey]);if(!r.rows[0])throw new GameWalletConflictError("System wallet account is not provisioned.");return r.rows[0].account_id;}
 async balance(x:{appId:AppId;appUserId:AppUserId;currencyCode:string}):Promise<GameWalletBalance>{
  const r=await this.pool.query<A>(`SELECT account_id,balance_minor::text,updated_at FROM social_game_wallet_accounts WHERE app_id=$1 AND app_user_id=$2 AND currency_code=$3 AND account_type='player'`,[x.appId,x.appUserId,x.currencyCode]);
  return {appId:x.appId,appUserId:x.appUserId,currencyCode:x.currencyCode,balanceMinor:r.rows[0]?.balance_minor??"0",updatedAt:r.rows[0]?.updated_at??new Date(0)};
 }
 async move(x:{appId:AppId;currencyCode:string;sourceAccountId:string;destinationAccountId:string;amountMinor:string;kind:"credit"|"debit"|"transfer";idempotencyKey:string;requestHash:string;metadata:Readonly<Record<string,unknown>>;ledgerId:string;now:Date}):Promise<GameWalletLedgerEntry>{
  const c=await this.pool.connect();try{
   await c.query("BEGIN");
   // Serialize the same app-scoped idempotency key even when retries target different account pairs.
   await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`${x.appId}:${x.idempotencyKey}`]);
   const prior=await c.query<L&{request_hash:string}>(`SELECT ledger_id,app_id,currency_code,operation_kind,source_account_id,destination_account_id,amount_minor::text,created_at,request_hash FROM social_game_wallet_ledger WHERE app_id=$1 AND idempotency_key=$2 FOR UPDATE`,[x.appId,x.idempotencyKey]);
   if(prior.rows[0]){const p=prior.rows[0];if(p.request_hash!==x.requestHash)throw new GameWalletConflictError("Idempotency key was already used with a different request.");await c.query("COMMIT");return this.entry(p);}
   const ids=[x.sourceAccountId,x.destinationAccountId].sort();
   const locked=await c.query<A>(`SELECT account_id,balance_minor::text,updated_at,account_type FROM social_game_wallet_accounts WHERE app_id=$1 AND currency_code=$2 AND account_id=ANY($3::uuid[]) ORDER BY account_id FOR UPDATE`,[x.appId,x.currencyCode,ids]);
   if(locked.rowCount!==2)throw new GameWalletConflictError("Wallet account not found.");
   // Recheck after acquiring account locks: a concurrent retry may have
   // committed while this transaction was waiting.
   const raced=await c.query<L&{request_hash:string}>(`SELECT ledger_id,app_id,currency_code,operation_kind,source_account_id,destination_account_id,amount_minor::text,created_at,request_hash FROM social_game_wallet_ledger WHERE app_id=$1 AND idempotency_key=$2`,[x.appId,x.idempotencyKey]);
   if(raced.rows[0]){if(raced.rows[0].request_hash!==x.requestHash)throw new GameWalletConflictError("Idempotency key was already used with a different request.");await c.query("COMMIT");return this.entry(raced.rows[0]);}
   const source=locked.rows.find(a=>a.account_id===x.sourceAccountId)!;
   if(source.account_type==="player"&&BigInt(source.balance_minor)<BigInt(x.amountMinor))throw new GameWalletConflictError("Insufficient wallet funds.");
   await c.query("UPDATE social_game_wallet_accounts SET balance_minor=balance_minor-$3::numeric,updated_at=$4 WHERE app_id=$1 AND account_id=$2",[x.appId,x.sourceAccountId,x.amountMinor,x.now]);
   await c.query("UPDATE social_game_wallet_accounts SET balance_minor=balance_minor+$3::numeric,updated_at=$4 WHERE app_id=$1 AND account_id=$2",[x.appId,x.destinationAccountId,x.amountMinor,x.now]);
   const r=await c.query<L>(`INSERT INTO social_game_wallet_ledger(ledger_id,app_id,currency_code,idempotency_key,operation_kind,source_account_id,destination_account_id,amount_minor,request_hash,metadata,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9,$10::jsonb,$11) RETURNING ledger_id,app_id,currency_code,operation_kind,source_account_id,destination_account_id,amount_minor::text,created_at`,[x.ledgerId,x.appId,x.currencyCode,x.idempotencyKey,x.kind,x.sourceAccountId,x.destinationAccountId,x.amountMinor,x.requestHash,JSON.stringify(x.metadata),x.now]);
   await c.query("COMMIT");return this.entry(r.rows[0]!);
  }catch(e){try{await c.query("ROLLBACK");}catch{}if((e as {code?:string})?.code==="23505")throw new GameWalletConflictError("Concurrent idempotent wallet operation.");throw e;}finally{c.release();}
 }
 async history(x:{appId:AppId;appUserId:AppUserId;currencyCode:string;limit:number}):Promise<readonly GameWalletLedgerEntry[]>{
  const r=await this.pool.query<L>(`SELECT DISTINCT l.ledger_id,l.app_id,l.currency_code,l.operation_kind,l.source_account_id,l.destination_account_id,l.amount_minor::text,l.created_at FROM social_game_wallet_ledger l JOIN social_game_wallet_accounts a ON a.app_id=l.app_id AND a.currency_code=l.currency_code AND a.account_id IN(l.source_account_id,l.destination_account_id) WHERE l.app_id=$1 AND a.app_user_id=$2 AND l.currency_code=$3 ORDER BY l.created_at DESC,l.ledger_id DESC LIMIT $4`,[x.appId,x.appUserId,x.currencyCode,x.limit]);return r.rows.map(v=>this.entry(v));
 }
 private entry(r:L):GameWalletLedgerEntry{return {ledgerId:r.ledger_id,appId:r.app_id as AppId,currencyCode:r.currency_code,operation:r.operation_kind,sourceAccountId:r.source_account_id,destinationAccountId:r.destination_account_id,amountMinor:String(r.amount_minor),createdAt:r.created_at};}
}
