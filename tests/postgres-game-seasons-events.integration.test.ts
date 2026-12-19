import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {GameSeasonsEventsService} from "../src/game-data/game-seasons-events.service.js";
import {PostgresGameSeasonsEventsPersistence} from "../src/postgres/game-seasons-events.persistence.js";
import {GameLiveOperationsService} from "../src/game-data/game-live-operations.service.js";
import {PostgresGameLiveOperationsPersistence} from "../src/postgres/game-live-operations.persistence.js";
import type {AppCapabilityChecker} from "../src/app-capabilities/app-capabilities.types.js";
import type {AppId,AppUserId} from "../src/identity/identity.types.js";
const url=process.env.SOCIAL_CORE_ADMIN_DATABASE_URL??process.env.DATABASE_URL;
const caps:AppCapabilityChecker={async assertEnabled(){},async isEnabled(){return true;}};
test("PostgreSQL seasons and events enforce time windows, score idempotency and leaderboards",{skip:!url},async()=>{
 const pool=new Pool({connectionString:url,max:5}),suffix=randomUUID().replaceAll("-","");
 const appId=`season-${suffix}` as AppId,player=`season-player-${suffix}` as AppUserId,operator=`operator-${suffix}`;
 let clock=new Date("2026-01-15T12:00:00.000Z");
 const service=new GameSeasonsEventsService(new PostgresGameSeasonsEventsPersistence(pool),caps,()=>clock);
 const live=new GameLiveOperationsService(new PostgresGameLiveOperationsPersistence(pool),caps,()=>clock);
 try{
  await pool.query("INSERT INTO social_apps(app_id,slug,display_name,status,created_at,updated_at) VALUES($1,$2,$2,'active',$3,$3)",[appId,`season-${suffix}`,clock]);
  await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)",[appId,player]);
  const season=await service.registerSeason({appId,seasonCode:"winter.2026",title:"Winter Season",timezone:"Europe/Berlin",startsAt:new Date("2026-01-01T00:00:00Z"),endsAt:new Date("2026-02-01T00:00:00Z")});
  assert.equal(season.status,"active");
  await service.registerEvent({appId,seasonCode:"winter.2026",eventCode:"launch.week",title:"Launch Week",startsAt:new Date("2026-01-10T00:00:00Z"),endsAt:new Date("2026-01-20T00:00:00Z")});
  await live.setLimits({appId,seasonCode:"winter.2026",eventCode:"launch.week",actorId:operator,capacity:1,maxParticipationsPerPlayer:2});
  const joined=await live.join({appId,seasonCode:"winter.2026",eventCode:"launch.week",appUserId:player});
  assert.equal(joined.appUserId,player);
  assert.equal((await live.get({appId,seasonCode:"winter.2026",eventCode:"launch.week"})).participantCount,1);
  const first=await service.recordScore({appId,appUserId:player,seasonCode:"winter.2026",eventCode:"launch.week",points:"25",idempotencyKey:"season-score-event-0001"});
  assert.equal(first.score.score,"25");
  const replay=await service.recordScore({appId,appUserId:player,seasonCode:"winter.2026",eventCode:"launch.week",points:"25",idempotencyKey:"season-score-event-0001"});
  assert.equal(replay.event.scoreEventId,first.event.scoreEventId);
  assert.equal(replay.score.score,"25");
  assert.equal((await service.getEventLeaderboard({appId,seasonCode:"winter.2026",eventCode:"launch.week"}))[0]?.score,"25");
  assert.equal((await service.getSeasonLeaderboard({appId,seasonCode:"winter.2026"}))[0]?.score,"25");
  await live.setEnabled({appId,seasonCode:"winter.2026",eventCode:"launch.week",actorId:operator,enabled:false});
  await assert.rejects(()=>service.recordScore({appId,appUserId:player,seasonCode:"winter.2026",eventCode:"launch.week",points:"1",idempotencyKey:"season-score-event-0003"}),/disabled/);
  await live.setEnabled({appId,seasonCode:"winter.2026",eventCode:"launch.week",actorId:operator,enabled:true});
  const audit=await live.history({appId,seasonCode:"winter.2026",eventCode:"launch.week",limit:20});
  assert.equal(audit.length,3);
  assert.equal(audit[0]?.actorId,operator);
  await live.leave({appId,seasonCode:"winter.2026",eventCode:"launch.week",appUserId:player});\n  await live.join({appId,seasonCode:"winter.2026",eventCode:"launch.week",appUserId:player});\n  await live.leave({appId,seasonCode:"winter.2026",eventCode:"launch.week",appUserId:player});\n  await assert.rejects(()=>live.join({appId,seasonCode:"winter.2026",eventCode:"launch.week",appUserId:player}),/participation limit/);\n  const cancelled=await live.cancel({appId,seasonCode:"winter.2026",eventCode:"launch.week",actorId:operator,reason:"Operator cancelled the live event."});\n  assert.ok(cancelled.cancelledAt);\n  assert.equal(cancelled.cancellationReason,"Operator cancelled the live event.");\n  await assert.rejects(()=>live.setEnabled({appId,seasonCode:"winter.2026",eventCode:"launch.week",actorId:operator,enabled:true}),/cancelled/);
  await assert.rejects(()=>pool.query("UPDATE social_game_event_score_events SET points=1 WHERE app_id=$1",[appId]),/append-only/);
  await assert.rejects(()=>pool.query("DELETE FROM social_game_seasons WHERE app_id=$1",[appId]),/immutable/);
  clock=new Date("2026-01-21T00:00:00Z");
  const afterClose=await service.recordScore({appId,appUserId:player,seasonCode:"winter.2026",eventCode:"launch.week",points:"25",idempotencyKey:"season-score-event-0001"});
  assert.equal(afterClose.score.score,"25");
  await assert.rejects(()=>service.recordScore({appId,appUserId:player,seasonCode:"winter.2026",eventCode:"launch.week",points:"1",idempotencyKey:"season-score-event-0002"}),/active/);
 }finally{
  try{
   await pool.query("ALTER TABLE social_game_event_operation_history DISABLE TRIGGER social_game_event_operation_history_immutable");
   await pool.query("DELETE FROM social_game_event_operation_history WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_event_participants WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_event_operations WHERE app_id=$1",[appId]);
   await pool.query("ALTER TABLE social_game_event_score_events DISABLE TRIGGER social_game_event_score_event_immutable");
   await pool.query("ALTER TABLE social_game_season_events DISABLE TRIGGER social_game_season_event_immutable");
   await pool.query("ALTER TABLE social_game_seasons DISABLE TRIGGER social_game_season_immutable");
   await pool.query("DELETE FROM social_game_event_score_events WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_event_player_scores WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_season_events WHERE app_id=$1",[appId]);
   await pool.query("DELETE FROM social_game_seasons WHERE app_id=$1",[appId]);
  }finally{
   await pool.query("ALTER TABLE social_game_event_operation_history ENABLE TRIGGER social_game_event_operation_history_immutable");
   await pool.query("ALTER TABLE social_game_event_score_events ENABLE TRIGGER social_game_event_score_event_immutable");
   await pool.query("ALTER TABLE social_game_season_events ENABLE TRIGGER social_game_season_event_immutable");
   await pool.query("ALTER TABLE social_game_seasons ENABLE TRIGGER social_game_season_immutable");
  }
  await pool.query("DELETE FROM social_app_accounts WHERE app_id=$1",[appId]);
  await pool.query("DELETE FROM social_apps WHERE app_id=$1",[appId]);
  await pool.end();
 }
});
