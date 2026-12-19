import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { GameAchievementService } from "../src/game-data/game-achievement.service.js";
import { GameProgressionService } from "../src/game-data/game-progression.service.js";
import { GameRewardService } from "../src/game-data/game-reward.service.js";
import { PostgresGameAchievementPersistence } from "../src/postgres/game-achievement.persistence.js";
import { PostgresGameProgressionPersistence } from "../src/postgres/game-progression.persistence.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const databaseUrl=process.env.SOCIAL_CORE_ADMIN_DATABASE_URL??process.env.DATABASE_URL;
const capabilities:AppCapabilityChecker={async assertEnabled(){},async isEnabled(){return true;}};

test("PostgreSQL achievements enforce progression, idempotent unlocks and append-only records",{skip:!databaseUrl},async()=>{
 const pool=new Pool({connectionString:databaseUrl,max:6});
 const suffix=randomUUID().replaceAll("-","");
 const appId=`achievement-${suffix}` as AppId;
 const player=`achievement-player-${suffix}` as AppUserId;
 const now=new Date();
 const progression=new GameProgressionService(new PostgresGameProgressionPersistence(pool),capabilities);
 const achievements=new GameAchievementService(new PostgresGameAchievementPersistence(pool),progression,{} as GameRewardService,capabilities);
 try{
  await pool.query("INSERT INTO social_apps(app_id,slug,display_name,status,created_at,updated_at) VALUES($1,$2,$2,'active',$3,$3)",[appId,`achievement-${suffix}`,now]);
  await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)",[appId,player]);
  await progression.registerTrack({appId,trackCode:"account.level",levelThresholds:["0","100"],description:"Account level"});
  await achievements.register({appId,achievementCode:"first.victory",description:"First victory",progressionTrackCode:"account.level",minimumTotalXp:"100"});
  await assert.rejects(()=>achievements.unlock({appId,appUserId:player,achievementCode:"first.victory",idempotencyKey:"achievement-event-001"}),/requirement has not been met/);
  await progression.award({appId,trackCode:"account.level",appUserId:player,amountXp:"100",idempotencyKey:"achievement-xp-event-001"});
  const input={appId,appUserId:player,achievementCode:"first.victory",idempotencyKey:"achievement-event-001"};
  const [first,retry]=await Promise.all([achievements.unlock(input),achievements.unlock(input)]);
  assert.equal(first.unlock.unlockId,retry.unlock.unlockId);
  assert.equal((await achievements.getUnlock(input))?.unlockId,first.unlock.unlockId);
  await assert.rejects(()=>achievements.unlock({...input,idempotencyKey:"achievement-event-002"}),/already been unlocked/);
  await assert.rejects(()=>pool.query("UPDATE social_game_achievement_unlocks SET metadata='{}'::jsonb WHERE app_id=$1",[appId]),/append-only/);
  await assert.rejects(()=>pool.query("DELETE FROM social_game_achievement_definitions WHERE app_id=$1",[appId]),/immutable/);
 }finally{
  try{
   await pool.query("ALTER TABLE social_game_achievement_definitions DISABLE TRIGGER social_game_achievement_definition_immutable");
   await pool.query("ALTER TABLE social_game_achievement_unlocks DISABLE TRIGGER social_game_achievement_unlock_immutable");
   await pool.query("DELETE FROM social_game_achievement_unlocks WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_achievement_definitions WHERE app_id=$1",[appId]);
   await pool.query("ALTER TABLE social_game_progression_tracks DISABLE TRIGGER social_game_progression_track_immutable");
   await pool.query("ALTER TABLE social_game_progression_events DISABLE TRIGGER social_game_progression_event_immutable");
   await pool.query("DELETE FROM social_game_player_progress WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_progression_events WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_progression_tracks WHERE app_id=$1",[appId]);
  }finally{
   await pool.query("ALTER TABLE social_game_achievement_definitions ENABLE TRIGGER social_game_achievement_definition_immutable");
   await pool.query("ALTER TABLE social_game_achievement_unlocks ENABLE TRIGGER social_game_achievement_unlock_immutable");
   await pool.query("ALTER TABLE social_game_progression_tracks ENABLE TRIGGER social_game_progression_track_immutable");
   await pool.query("ALTER TABLE social_game_progression_events ENABLE TRIGGER social_game_progression_event_immutable");
  }
  await pool.query("DELETE FROM social_app_accounts WHERE app_id=$1",[appId]);
  await pool.query("DELETE FROM social_apps WHERE app_id=$1",[appId]);
  await pool.end();
 }
});
