import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { GameQuestService } from "../src/game-data/game-quest.service.js";
import { GameProgressionService } from "../src/game-data/game-progression.service.js";
import { GameRewardService } from "../src/game-data/game-reward.service.js";
import { PostgresGameQuestPersistence } from "../src/postgres/game-quest.persistence.js";
import { PostgresGameProgressionPersistence } from "../src/postgres/game-progression.persistence.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";

const databaseUrl=process.env.SOCIAL_CORE_ADMIN_DATABASE_URL??process.env.DATABASE_URL;
const capabilities:AppCapabilityChecker={async assertEnabled(){},async isEnabled(){return true;}};

test("PostgreSQL quests enforce multi-objective completion, idempotency and progression rewards",{skip:!databaseUrl},async()=>{
 const pool=new Pool({connectionString:databaseUrl,max:6});
 const suffix=randomUUID().replaceAll("-","");
 const appId=`quest-${suffix}` as AppId;
 const player=`quest-player-${suffix}` as AppUserId;
 const now=new Date();
 const progression=new GameProgressionService(new PostgresGameProgressionPersistence(pool),capabilities);
 const quests=new GameQuestService(new PostgresGameQuestPersistence(pool),progression,{} as GameRewardService,capabilities);
 try{
  await pool.query("INSERT INTO social_apps(app_id,slug,display_name,status,created_at,updated_at) VALUES($1,$2,$2,'active',$3,$3)",[appId,`quest-${suffix}`,now]);
  await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)",[appId,player]);
  await progression.registerTrack({appId,trackCode:"account.level",levelThresholds:["0","100"],description:"Account level"});
  await quests.register({appId,questCode:"first.expedition",description:"Complete expedition",objectives:[
   {objectiveCode:"visit",description:"Visit two places",targetCount:"2"},
   {objectiveCode:"collect",description:"Collect one relic",targetCount:"1"},
  ],progressionTrackCode:"account.level",xpReward:"50"});
  await quests.start({appId,appUserId:player,questCode:"first.expedition",idempotencyKey:"quest-start-event-001"});
  const visit=await quests.recordProgress({appId,appUserId:player,questCode:"first.expedition",objectiveCode:"visit",amount:"2",idempotencyKey:"quest-visit-event-001"});
  assert.equal(visit.quest.status,"active");
  const completed=await quests.recordProgress({appId,appUserId:player,questCode:"first.expedition",objectiveCode:"collect",amount:"1",idempotencyKey:"quest-collect-event-001"});
  assert.equal(completed.quest.status,"completed");
  assert.ok(completed.quest.completedAt);
  assert.equal((await progression.getProgress({appId,trackCode:"account.level",appUserId:player})).totalXp,"50");
  const replay=await quests.recordProgress({appId,appUserId:player,questCode:"first.expedition",objectiveCode:"collect",amount:"1",idempotencyKey:"quest-collect-event-001"});
  assert.equal(replay.event.eventId,completed.event.eventId);
  assert.equal((await progression.getProgress({appId,trackCode:"account.level",appUserId:player})).totalXp,"50");
  await assert.rejects(()=>quests.recordProgress({appId,appUserId:player,questCode:"first.expedition",objectiveCode:"visit",amount:"1",idempotencyKey:"quest-after-completion-001"}),/Completed quests/);
  await assert.rejects(()=>pool.query("UPDATE social_game_quest_progress_events SET amount=1 WHERE app_id=$1",[appId]),/append-only/);
  await assert.rejects(()=>pool.query("DELETE FROM social_game_quest_definitions WHERE app_id=$1",[appId]),/immutable/);
 }finally{
  try{
   await pool.query("ALTER TABLE social_game_quest_definitions DISABLE TRIGGER social_game_quest_definition_immutable");
   await pool.query("ALTER TABLE social_game_quest_objectives DISABLE TRIGGER social_game_quest_objective_immutable");
   await pool.query("ALTER TABLE social_game_quest_progress_events DISABLE TRIGGER social_game_quest_progress_event_immutable");
   await pool.query("ALTER TABLE social_game_progression_tracks DISABLE TRIGGER social_game_progression_track_immutable");
   await pool.query("ALTER TABLE social_game_progression_events DISABLE TRIGGER social_game_progression_event_immutable");
   await pool.query("DELETE FROM social_game_quest_progress_events WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_quest_objective_progress WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_player_quests WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_quest_objectives WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_quest_definitions WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_player_progress WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_progression_events WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_progression_tracks WHERE app_id=$1",[appId]);
  }finally{
   await pool.query("ALTER TABLE social_game_quest_definitions ENABLE TRIGGER social_game_quest_definition_immutable");
   await pool.query("ALTER TABLE social_game_quest_objectives ENABLE TRIGGER social_game_quest_objective_immutable");
   await pool.query("ALTER TABLE social_game_quest_progress_events ENABLE TRIGGER social_game_quest_progress_event_immutable");
   await pool.query("ALTER TABLE social_game_progression_tracks ENABLE TRIGGER social_game_progression_track_immutable");
   await pool.query("ALTER TABLE social_game_progression_events ENABLE TRIGGER social_game_progression_event_immutable");
  }
  await pool.query("DELETE FROM social_app_accounts WHERE app_id=$1",[appId]);
  await pool.query("DELETE FROM social_apps WHERE app_id=$1",[appId]);
  await pool.end();
 }
});
