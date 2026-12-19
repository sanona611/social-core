import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { GameProgressionService } from "../src/game-data/game-progression.service.js";
import { PostgresGameProgressionPersistence } from "../src/postgres/game-progression.persistence.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const databaseUrl=process.env.SOCIAL_CORE_ADMIN_DATABASE_URL??process.env.DATABASE_URL;
const capabilities:AppCapabilityChecker={async assertEnabled(){},async isEnabled(){return true;}};

test("PostgreSQL progression awards are idempotent, append-only and update levels atomically",{skip:!databaseUrl},async()=>{
 const pool=new Pool({connectionString:databaseUrl,max:6});
 const suffix=randomUUID().replaceAll("-","");
 const appId=`progress-${suffix}` as AppId;
 const player=`progress-player-${suffix}` as AppUserId;
 const now=new Date();
 const service=new GameProgressionService(new PostgresGameProgressionPersistence(pool),capabilities);
 try{
  await pool.query("INSERT INTO social_apps(app_id,slug,display_name,status,created_at,updated_at) VALUES($1,$2,$2,'active',$3,$3)",[appId,`progress-${suffix}`,now]);
  await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)",[appId,player]);
  await service.registerTrack({appId,trackCode:"account.level",levelThresholds:["0","100","250"],description:"Account level"});
  const input={appId,trackCode:"account.level",appUserId:player,amountXp:"60",idempotencyKey:"progress-event-0001"};
  const [first,retry]=await Promise.all([service.award(input),service.award(input)]);
  assert.equal(first.event.eventId,retry.event.eventId);
  assert.equal(first.progress.totalXp,"60");
  assert.equal(retry.progress.totalXp,"60");
  assert.equal((await service.award({...input,amountXp:"40",idempotencyKey:"progress-event-0002"})).progress.level,2);
  const final=await service.award({...input,amountXp:"110",idempotencyKey:"progress-event-0003"});
  assert.equal(final.progress.totalXp,"210");
  assert.equal(final.progress.level,2);
  assert.equal(final.progress.xpIntoLevel,"110");
  assert.equal(final.progress.xpToNextLevel,"40");
  await assert.rejects(()=>service.award({...input,amountXp:"61"}),/different progression request/);
  await assert.rejects(()=>pool.query("UPDATE social_game_progression_events SET amount_xp=1 WHERE app_id=$1",[appId]),/append-only/);
  await assert.rejects(()=>pool.query("INSERT INTO social_game_progression_tracks(app_id,track_code,level_thresholds,description) VALUES($1,'invalid.track',ARRAY[0,100,90]::numeric[],'Invalid')",[appId]),/strictly increasing/);
  assert.equal((await service.getProgress({appId,trackCode:"account.level",appUserId:player})).totalXp,"210");
  assert.equal((await service.history({appId,trackCode:"account.level",appUserId:player})).length,3);
 }finally{
  try{
   await pool.query("ALTER TABLE social_game_progression_tracks DISABLE TRIGGER social_game_progression_track_immutable");
   await pool.query("ALTER TABLE social_game_progression_events DISABLE TRIGGER social_game_progression_event_immutable");
   await pool.query("DELETE FROM social_game_player_progress WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_progression_events WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_progression_tracks WHERE app_id=$1",[appId]);
  }finally{
   await pool.query("ALTER TABLE social_game_progression_tracks ENABLE TRIGGER social_game_progression_track_immutable");
   await pool.query("ALTER TABLE social_game_progression_events ENABLE TRIGGER social_game_progression_event_immutable");
  }
  await pool.query("DELETE FROM social_app_accounts WHERE app_id=$1",[appId]);
  await pool.query("DELETE FROM social_apps WHERE app_id=$1",[appId]);
  await pool.end();
 }
});
