import type { Pool, QueryResultRow } from "pg";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type {
  GameEventSettlementRepository, GameEventSettlement, GameEventSettlementEntry, GameEventSettlementTier,
} from "../game-data/game-event-settlement.types.js";
import { GameEventSettlementConflictError } from "../game-data/game-event-settlement.types.js";

interface SettlementRow extends QueryResultRow {
  app_id:string; settlement_id:string; season_code:string; event_code:string; actor_id:string;
  participant_count:number; request_hash:string; created_at:Date;
}
interface ScoreRow extends QueryResultRow { app_user_id:string; score:string; }
interface EntryRow extends QueryResultRow {
  app_id:string; settlement_id:string; app_user_id:string; rank:number; score:string;
  reward_code:string|null; grant_id:string|null; ledger_id:string|null;
}
export class PostgresGameEventSettlementPersistence implements GameEventSettlementRepository {
  constructor(private readonly pool:Pool) {}

  async create(x:{
    appId:AppId;settlementId:string;seasonCode:string;eventCode:string;actorId:string;
    tiers:readonly GameEventSettlementTier[];requestHash:string;now:Date;
  }):Promise<GameEventSettlement>{
    const c=await this.pool.connect();
    try{
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`${x.appId}:${x.seasonCode}:${x.eventCode}`]);
      const event=await c.query<{event_id:string;ends_at:Date}>(
        `SELECT event_id,ends_at FROM social_game_season_events
         WHERE app_id=$1 AND season_code=$2 AND event_code=$3 FOR UPDATE`,
        [x.appId,x.seasonCode,x.eventCode]);
      if(!event.rows[0])throw new GameEventSettlementConflictError("Event was not found.");
      if(event.rows[0].ends_at>x.now)throw new GameEventSettlementConflictError("An event can only be settled after its scheduled end.");
      const operation=await c.query<{cancelled_at:Date|null}>(
        `SELECT cancelled_at FROM social_game_event_operations
         WHERE app_id=$1 AND season_code=$2 AND event_code=$3`,
        [x.appId,x.seasonCode,x.eventCode]);
      if(operation.rows[0]?.cancelled_at)throw new GameEventSettlementConflictError("A cancelled event cannot be settled.");
      const existing=await c.query<SettlementRow>(
        `SELECT app_id,settlement_id,season_code,event_code,actor_id,participant_count,request_hash,created_at
         FROM social_game_event_settlements WHERE app_id=$1 AND season_code=$2 AND event_code=$3`,
        [x.appId,x.seasonCode,x.eventCode]);
      if(existing.rows[0]){
        if(existing.rows[0].request_hash!==x.requestHash)throw new GameEventSettlementConflictError("Event was already settled with a different reward policy.");
        await c.query("COMMIT");
        return this.map(existing.rows[0]);
      }
      const scores=await c.query<ScoreRow>(
        `SELECT app_user_id,score::text FROM social_game_event_player_scores
         WHERE app_id=$1 AND event_id=$2 ORDER BY score DESC,app_user_id ASC LIMIT 10001`,
        [x.appId,event.rows[0].event_id]);
      if(scores.rows.length>10000)throw new GameEventSettlementConflictError("Event settlement is limited to 10000 scored participants.");
      const header=await c.query<SettlementRow>(
        `INSERT INTO social_game_event_settlements
         (app_id,settlement_id,season_code,event_code,actor_id,participant_count,request_hash,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING app_id,settlement_id,season_code,event_code,actor_id,participant_count,request_hash,created_at`,
        [x.appId,x.settlementId,x.seasonCode,x.eventCode,x.actorId,scores.rows.length,x.requestHash,x.now]);
      let rank=0,previousScore:string|null=null;
      for(let i=0;i<scores.rows.length;i++){
        const row=scores.rows[i]!;
        if(previousScore!==row.score)rank=i+1;
        previousScore=row.score;
        const tier=x.tiers.find(t=>rank>=t.fromRank&&rank<=t.toRank);
        await c.query(
          `INSERT INTO social_game_event_settlement_entries
           (app_id,settlement_id,app_user_id,rank,score,reward_code)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [x.appId,x.settlementId,row.app_user_id,rank,row.score,tier?.rewardCode??null]);
      }
      await c.query("COMMIT");
      return this.map(header.rows[0]!);
    }catch(error){
      await c.query("ROLLBACK").catch(()=>undefined);
      if((error as {code?:string}).code==="23505")throw new GameEventSettlementConflictError("Event settlement already exists.");
      throw error;
    }finally{c.release();}
  }

  async get(x:{appId:AppId;settlementId:string}):Promise<GameEventSettlement>{
    const r=await this.pool.query<SettlementRow>(
      `SELECT app_id,settlement_id,season_code,event_code,actor_id,participant_count,request_hash,created_at
       FROM social_game_event_settlements WHERE app_id=$1 AND settlement_id=$2`,
      [x.appId,x.settlementId]);
    if(!r.rows[0])throw new GameEventSettlementConflictError("Event settlement was not found.");
    return this.map(r.rows[0]);
  }

  async listEntries(x:{appId:AppId;settlementId:string;limit:number}):Promise<readonly GameEventSettlementEntry[]>{
    const r=await this.pool.query<EntryRow>(
      `SELECT app_id,settlement_id,app_user_id,rank,score::text,reward_code,grant_id,ledger_id
       FROM social_game_event_settlement_entries WHERE app_id=$1 AND settlement_id=$2
       ORDER BY rank ASC,app_user_id ASC LIMIT $3`,
      [x.appId,x.settlementId,x.limit]);
    return r.rows.map(row=>this.entry(row));
  }

  async listPending(x:{appId:AppId;settlementId:string;limit:number}):Promise<readonly GameEventSettlementEntry[]>{
    const r=await this.pool.query<EntryRow>(
      `SELECT app_id,settlement_id,app_user_id,rank,score::text,reward_code,grant_id,ledger_id
       FROM social_game_event_settlement_entries
       WHERE app_id=$1 AND settlement_id=$2 AND reward_code IS NOT NULL AND grant_id IS NULL
       ORDER BY rank ASC,app_user_id ASC LIMIT $3`,
      [x.appId,x.settlementId,x.limit]);
    return r.rows.map(row=>this.entry(row));
  }

  async countPending(x:{appId:AppId;settlementId:string}):Promise<number>{
    const r=await this.pool.query<{count:string}>(
      `SELECT count(*)::text AS count FROM social_game_event_settlement_entries
       WHERE app_id=$1 AND settlement_id=$2 AND reward_code IS NOT NULL AND grant_id IS NULL`,
      [x.appId,x.settlementId]);
    return Number(r.rows[0]?.count??"0");
  }

  async markGranted(x:{appId:AppId;settlementId:string;appUserId:AppUserId;grantId:string;ledgerId:string}):Promise<void>{
    const r=await this.pool.query(
      `UPDATE social_game_event_settlement_entries SET grant_id=$4,ledger_id=$5
       WHERE app_id=$1 AND settlement_id=$2 AND app_user_id=$3 AND grant_id IS NULL`,
      [x.appId,x.settlementId,x.appUserId,x.grantId,x.ledgerId]);
    if(r.rowCount===1)return;
    const existing=await this.pool.query<{grant_id:string|null;ledger_id:string|null}>(
      `SELECT grant_id,ledger_id FROM social_game_event_settlement_entries
       WHERE app_id=$1 AND settlement_id=$2 AND app_user_id=$3`,
      [x.appId,x.settlementId,x.appUserId]);
    if(existing.rows[0]?.grant_id!==x.grantId||existing.rows[0]?.ledger_id!==x.ledgerId){
      throw new GameEventSettlementConflictError("Settlement reward state changed unexpectedly.");
    }
  }

  private map(row:SettlementRow):GameEventSettlement{
    return {appId:row.app_id as AppId,settlementId:row.settlement_id,seasonCode:row.season_code,
      eventCode:row.event_code,actorId:row.actor_id,participantCount:row.participant_count,
      requestHash:row.request_hash,createdAt:row.created_at};
  }
  private entry(row:EntryRow):GameEventSettlementEntry{
    return {appId:row.app_id as AppId,settlementId:row.settlement_id,appUserId:row.app_user_id as AppUserId,
      rank:row.rank,score:row.score,rewardCode:row.reward_code,grantId:row.grant_id,ledgerId:row.ledger_id};
  }
}
