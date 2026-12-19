import type {Pool,PoolClient,QueryResultRow} from "pg";
import type {AppId,AppUserId} from "../identity/identity.types.js";
import type {GameSeasonsEventsRepository,GameSeason,GameSeasonEvent,GameEventScore,GameEventScoreEvent,GameLeaderboardEntry} from "../game-data/game-seasons-events.types.js";
import {GameSeasonEventConflictError} from "../game-data/game-seasons-events.types.js";
interface S extends QueryResultRow{app_id:string;season_code:string;title:string;timezone:string;starts_at:Date;ends_at:Date;created_at:Date;}
interface V extends QueryResultRow{app_id:string;event_id:string;season_code:string;event_code:string;title:string;starts_at:Date;ends_at:Date;created_at:Date;}
interface Score extends QueryResultRow{app_id:string;event_id:string;event_code:string;season_code:string;app_user_id:string;score:string;updated_at:Date;}
interface ScoreEvent extends QueryResultRow{app_id:string;score_event_id:string;event_id:string;event_code:string;season_code:string;app_user_id:string;points:string;idempotency_key:string;request_hash:string;created_at:Date;}
interface Window extends QueryResultRow{season_starts_at:Date;season_ends_at:Date;event_starts_at:Date;event_ends_at:Date;event_id:string;event_code:string;season_code:string;enabled:boolean;cancelled_at:Date|null;is_participant:boolean;}
export class PostgresGameSeasonsEventsPersistence implements GameSeasonsEventsRepository{
 constructor(private readonly pool:Pool){}
 async registerSeason(x:{appId:AppId;seasonCode:string;title:string;timezone:string;startsAt:Date;endsAt:Date;createdAt:Date}):Promise<GameSeason>{
  try{const r=await this.pool.query<S>(`INSERT INTO social_game_seasons(app_id,season_code,title,timezone,starts_at,ends_at,created_at)
   VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING app_id,season_code,title,timezone,starts_at,ends_at,created_at`,
   [x.appId,x.seasonCode,x.title,x.timezone,x.startsAt,x.endsAt,x.createdAt]);return this.season(r.rows[0]!,x.createdAt);}
  catch(e){if((e as {code?:string}).code==="23505")throw new GameSeasonEventConflictError("Season code is already registered.");throw e;}
 }
 async getSeason(x:{appId:AppId;seasonCode:string;now:Date}):Promise<GameSeason>{
  const r=await this.pool.query<S>("SELECT app_id,season_code,title,timezone,starts_at,ends_at,created_at FROM social_game_seasons WHERE app_id=$1 AND season_code=$2",[x.appId,x.seasonCode]);
  if(!r.rows[0])throw new GameSeasonEventConflictError("Season was not found.");return this.season(r.rows[0],x.now);
 }
 async registerEvent(x:{appId:AppId;eventId:string;seasonCode:string;eventCode:string;title:string;startsAt:Date;endsAt:Date;createdAt:Date}):Promise<GameSeasonEvent>{
  try{const r=await this.pool.query<V>(`INSERT INTO social_game_season_events(app_id,event_id,season_code,event_code,title,starts_at,ends_at,created_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING app_id,event_id,season_code,event_code,title,starts_at,ends_at,created_at`,
   [x.appId,x.eventId,x.seasonCode,x.eventCode,x.title,x.startsAt,x.endsAt,x.createdAt]);return this.event(r.rows[0]!,x.createdAt);}
  catch(e){if((e as {code?:string}).code==="23505")throw new GameSeasonEventConflictError("Event code is already registered in this season.");if((e as {code?:string}).code==="P0001")throw new GameSeasonEventConflictError("Event window must be contained in its season.");throw e;}
 }
 async getEvent(x:{appId:AppId;seasonCode:string;eventCode:string;now:Date}):Promise<GameSeasonEvent>{
  const r=await this.pool.query<V>("SELECT app_id,event_id,season_code,event_code,title,starts_at,ends_at,created_at FROM social_game_season_events WHERE app_id=$1 AND season_code=$2 AND event_code=$3",[x.appId,x.seasonCode,x.eventCode]);
  if(!r.rows[0])throw new GameSeasonEventConflictError("Season event was not found.");return this.event(r.rows[0],x.now);
 }
 async recordScore(x:{appId:AppId;eventId:string;appUserId:AppUserId;scoreEventId:string;points:string;idempotencyKey:string;requestHash:string;now:Date}):Promise<{event:GameEventScoreEvent;score:GameEventScore}>{
  const c=await this.pool.connect();
  try{
   await c.query("BEGIN");
   await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`${x.appId}:${x.idempotencyKey}`]);
   const prior=await c.query<ScoreEvent>(`SELECT app_id,score_event_id,event_id,event_code,season_code,app_user_id,points::text,idempotency_key,request_hash,created_at
    FROM social_game_event_score_events WHERE app_id=$1 AND idempotency_key=$2 FOR UPDATE`,[x.appId,x.idempotencyKey]);
   if(prior.rows[0]){
    if(prior.rows[0].request_hash!==x.requestHash)throw new GameSeasonEventConflictError("Score idempotency key was reused with a different request.");
    const score=await this.scoreRow(c,x.appId,prior.rows[0].event_id,prior.rows[0].app_user_id);
    await c.query("COMMIT");return{event:this.scoreEvent(prior.rows[0]),score:this.score(score)};
   }
   const eventRef=await c.query<{season_code:string;event_code:string}>("SELECT season_code,event_code FROM social_game_season_events WHERE app_id=$1 AND event_id=$2",[x.appId,x.eventId]);
   if(!eventRef.rows[0])throw new GameSeasonEventConflictError("Season event was not found.");
   await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`${x.appId}:${eventRef.rows[0].season_code}:${eventRef.rows[0].event_code}`]);
   const settled=await c.query("SELECT 1 FROM social_game_event_settlements WHERE app_id=$1 AND season_code=$2 AND event_code=$3",[x.appId,eventRef.rows[0].season_code,eventRef.rows[0].event_code]);
   if(settled.rowCount)throw new GameSeasonEventConflictError("Event scores are finalized by settlement.");
   const w=await c.query<Window>(`SELECT s.starts_at AS season_starts_at,s.ends_at AS season_ends_at,
    e.starts_at AS event_starts_at,e.ends_at AS event_ends_at,e.event_id,e.event_code,e.season_code,
    COALESCE(o.enabled,true) AS enabled,o.cancelled_at,
    EXISTS(SELECT 1 FROM social_game_event_participants p WHERE p.app_id=e.app_id AND p.season_code=e.season_code AND p.event_code=e.event_code AND p.app_user_id=$3 AND p.left_at IS NULL) AS is_participant
    FROM social_game_season_events e JOIN social_game_seasons s
     ON s.app_id=e.app_id AND s.season_code=e.season_code
    LEFT JOIN social_game_event_operations o ON o.app_id=e.app_id AND o.season_code=e.season_code AND o.event_code=e.event_code
    WHERE e.app_id=$1 AND e.event_id=$2 FOR SHARE OF e,s`,[x.appId,x.eventId,x.appUserId]);
   const window=w.rows[0];
   if(!window)throw new GameSeasonEventConflictError("Season event was not found.");
   if(!window.enabled||window.cancelled_at)throw new GameSeasonEventConflictError("Event scoring is disabled or the event is cancelled.");
   if(!window.is_participant)throw new GameSeasonEventConflictError("Player must have an active event participation before scoring.");
   if(x.now<window.season_starts_at||x.now>=window.season_ends_at||x.now<window.event_starts_at||x.now>=window.event_ends_at)
    throw new GameSeasonEventConflictError("Scores can only be recorded while both the season and event are active.");
   const up=await c.query<Score>(`INSERT INTO social_game_event_player_scores(app_id,event_id,event_code,season_code,app_user_id,score,updated_at)
    VALUES($1,$2,$3,$4,$5,$6::numeric,$7)
    ON CONFLICT(app_id,event_id,app_user_id) DO UPDATE SET score=social_game_event_player_scores.score+EXCLUDED.score,updated_at=EXCLUDED.updated_at
    RETURNING app_id,event_id,event_code,season_code,app_user_id,score::text,updated_at`,
    [x.appId,x.eventId,window.event_code,window.season_code,x.appUserId,x.points,x.now]);
   const ev=await c.query<ScoreEvent>(`INSERT INTO social_game_event_score_events(app_id,score_event_id,event_id,event_code,season_code,app_user_id,points,idempotency_key,request_hash,created_at)
    VALUES($1,$2,$3,$4,$5,$6,$7::numeric,$8,$9,$10)
    RETURNING app_id,score_event_id,event_id,event_code,season_code,app_user_id,points::text,idempotency_key,request_hash,created_at`,
    [x.appId,x.scoreEventId,x.eventId,window.event_code,window.season_code,x.appUserId,x.points,x.idempotencyKey,x.requestHash,x.now]);
   await c.query("COMMIT");return{event:this.scoreEvent(ev.rows[0]!),score:this.score(up.rows[0]!)};
  }catch(e){try{await c.query("ROLLBACK");}catch{}if((e as {code?:string}).code==="23505")throw new GameSeasonEventConflictError("Score idempotency key conflicts with an existing score event.");throw e;}
  finally{c.release();}
 }
 async getEventLeaderboard(x:{appId:AppId;eventId:string;limit:number}):Promise<readonly GameLeaderboardEntry[]>{
  const r=await this.pool.query<Score>(`SELECT app_id,event_id,event_code,season_code,app_user_id,score::text,updated_at
   FROM social_game_event_player_scores WHERE app_id=$1 AND event_id=$2
   ORDER BY score DESC,app_user_id ASC LIMIT $3`,[x.appId,x.eventId,x.limit]);
  return r.rows.map((v,i)=>({appUserId:v.app_user_id as AppUserId,score:v.score,rank:i+1}));
 }
 async getSeasonLeaderboard(x:{appId:AppId;seasonCode:string;limit:number}):Promise<readonly GameLeaderboardEntry[]>{
  const r=await this.pool.query<{app_user_id:string;score:string}>(`SELECT app_user_id,SUM(score)::text AS score
   FROM social_game_event_player_scores WHERE app_id=$1 AND season_code=$2
   GROUP BY app_user_id ORDER BY SUM(score) DESC,app_user_id ASC LIMIT $3`,[x.appId,x.seasonCode,x.limit]);
  return r.rows.map((v,i)=>({appUserId:v.app_user_id as AppUserId,score:v.score,rank:i+1}));
 }
 private season(r:S,now:Date):GameSeason{return{appId:r.app_id as AppId,seasonCode:r.season_code,title:r.title,timezone:r.timezone,startsAt:r.starts_at,endsAt:r.ends_at,status:now<r.starts_at?"scheduled":now<r.ends_at?"active":"completed",createdAt:r.created_at};}
 private event(r:V,now:Date):GameSeasonEvent{return{appId:r.app_id as AppId,eventId:r.event_id,seasonCode:r.season_code,eventCode:r.event_code,title:r.title,startsAt:r.starts_at,endsAt:r.ends_at,status:now<r.starts_at?"scheduled":now<r.ends_at?"active":"completed",createdAt:r.created_at};}
 private score(r:Score):GameEventScore{return{appId:r.app_id as AppId,eventId:r.event_id,eventCode:r.event_code,seasonCode:r.season_code,appUserId:r.app_user_id as AppUserId,score:r.score,updatedAt:r.updated_at};}
 private scoreEvent(r:ScoreEvent):GameEventScoreEvent{return{appId:r.app_id as AppId,scoreEventId:r.score_event_id,eventId:r.event_id,eventCode:r.event_code,seasonCode:r.season_code,appUserId:r.app_user_id as AppUserId,points:r.points,idempotencyKey:r.idempotency_key,createdAt:r.created_at};}
 private async scoreRow(db:Pool|PoolClient,appId:AppId,eventId:string,userId:string):Promise<Score>{const r=await db.query<Score>(`SELECT app_id,event_id,event_code,season_code,app_user_id,score::text,updated_at FROM social_game_event_player_scores WHERE app_id=$1 AND event_id=$2 AND app_user_id=$3`,[appId,eventId,userId]);if(!r.rows[0])throw new GameSeasonEventConflictError("Player score row was not found.");return r.rows[0];}
}
