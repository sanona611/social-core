import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { GameQuestRepository, GameQuestDefinition, GameQuestObjective, GamePlayerQuest, GameQuestObjectiveProgress, GameQuestProgressEvent } from "../game-data/game-quest.types.js";
import { GameQuestConflictError } from "../game-data/game-quest.types.js";

interface D extends QueryResultRow {
  app_id: string; quest_code: string; description: string; progression_track_code: string | null;
  xp_reward: string | null; reward_code: string | null; created_at: Date;
}
interface O extends QueryResultRow {
  objective_code: string; description: string; target_count: string; position: number;
}
interface Q extends QueryResultRow {
  app_id: string; quest_id: string; quest_code: string; app_user_id: string;
  status: "active" | "completed"; started_at: Date; completed_at: Date | null;
}
interface E extends QueryResultRow {
  app_id: string; event_id: string; quest_id: string; quest_code: string; app_user_id: string;
  objective_code: string; amount: string; idempotency_key: string; request_hash: string; created_at: Date;
}
interface P extends O { progress_count: string; }

export class PostgresGameQuestPersistence implements GameQuestRepository {
  constructor(private readonly pool: Pool) {}

  async register(x: Omit<GameQuestDefinition,"createdAt"> & { now: Date }): Promise<GameQuestDefinition> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query<D>(
        `INSERT INTO social_game_quest_definitions(app_id,quest_code,description,progression_track_code,xp_reward,reward_code,created_at)
         VALUES($1,$2,$3,$4,$5::numeric,$6,$7)
         RETURNING app_id,quest_code,description,progression_track_code,xp_reward::text,reward_code,created_at`,
        [x.appId,x.questCode,x.description,x.progressionTrackCode,x.xpReward,x.rewardCode,x.now],
      );
      for (const objective of x.objectives) {
        await client.query(
          `INSERT INTO social_game_quest_objectives(app_id,quest_code,objective_code,description,target_count,position)
           VALUES($1,$2,$3,$4,$5::numeric,$6)`,
          [x.appId,x.questCode,objective.objectiveCode,objective.description,objective.targetCount,objective.position],
        );
      }
      await client.query("COMMIT");
      return { ...this.definition(inserted.rows[0]!), objectives: x.objectives };
    } catch (error) {
      await this.rollback(client);
      if ((error as { code?: string }).code === "23505") throw new GameQuestConflictError("Quest code or objective position is already registered.");
      throw error;
    } finally { client.release(); }
  }

  async get(x: { appId: AppId; questCode: string }): Promise<GameQuestDefinition> {
    const r = await this.pool.query<D>(
      `SELECT app_id,quest_code,description,progression_track_code,xp_reward::text,reward_code,created_at
       FROM social_game_quest_definitions WHERE app_id=$1 AND quest_code=$2`,[x.appId,x.questCode],
    );
    if (!r.rows[0]) throw new GameQuestConflictError("Quest definition was not found.");
    const objectives = await this.objectives(x.appId,x.questCode);
    return { ...this.definition(r.rows[0]), objectives };
  }

  async start(x: { appId: AppId; questCode: string; appUserId: AppUserId; questId: string; idempotencyKey: string; requestHash: string; now: Date }): Promise<GamePlayerQuest> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`${x.appId}:${x.questCode}:${x.appUserId}`]);
      const prior = await client.query<Q>(
        `SELECT app_id,quest_id,quest_code,app_user_id,status,started_at,completed_at
         FROM social_game_player_quests WHERE app_id=$1 AND quest_code=$2 AND app_user_id=$3 FOR UPDATE`,
        [x.appId,x.questCode,x.appUserId],
      );
      if (prior.rows[0]) {
        const key = await client.query<{start_idempotency_key:string;start_request_hash:string}>(
          "SELECT start_idempotency_key,start_request_hash FROM social_game_player_quests WHERE app_id=$1 AND quest_id=$2",
          [x.appId,prior.rows[0].quest_id],
        );
        if (key.rows[0]?.start_idempotency_key !== x.idempotencyKey || key.rows[0]?.start_request_hash !== x.requestHash) {
          throw new GameQuestConflictError("Player has already started this quest.");
        }
        await client.query("COMMIT");
        return this.playerQuest(client,prior.rows[0]);
      }
      const inserted = await client.query<Q>(
        `INSERT INTO social_game_player_quests(app_id,quest_id,quest_code,app_user_id,status,start_idempotency_key,start_request_hash,started_at)
         VALUES($1,$2,$3,$4,'active',$5,$6,$7)
         RETURNING app_id,quest_id,quest_code,app_user_id,status,started_at,completed_at`,
        [x.appId,x.questId,x.questCode,x.appUserId,x.idempotencyKey,x.requestHash,x.now],
      );
      await client.query(
        `INSERT INTO social_game_quest_objective_progress(app_id,quest_id,quest_code,objective_code,progress_count,updated_at)
         SELECT o.app_id,$3,o.quest_code,o.objective_code,0,$4
         FROM social_game_quest_objectives o WHERE o.app_id=$1 AND o.quest_code=$2`,
        [x.appId,x.questCode,x.questId,x.now],
      );
      await client.query("COMMIT");
      return this.playerQuest(client,inserted.rows[0]!);
    } catch (error) {
      await this.rollback(client);
      if ((error as { code?: string }).code === "23505") throw new GameQuestConflictError("Quest start idempotency key conflicts with an existing start.");
      throw error;
    } finally { client.release(); }
  }

  async recordProgress(x: { appId: AppId; questId: string; appUserId: AppUserId; objectiveCode: string; amount: string; eventId: string; idempotencyKey: string; requestHash: string; now: Date }): Promise<{ event: GameQuestProgressEvent; quest: GamePlayerQuest }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`${x.appId}:${x.idempotencyKey}`]);
      const prior = await client.query<E>(
        `SELECT app_id,event_id,quest_id,quest_code,app_user_id,objective_code,amount::text,idempotency_key,request_hash,created_at
         FROM social_game_quest_progress_events WHERE app_id=$1 AND idempotency_key=$2 FOR UPDATE`,
        [x.appId,x.idempotencyKey],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== x.requestHash) throw new GameQuestConflictError("Quest progress idempotency key was reused with a different request.");
        const questRow = await this.questRow(client,x.appId,prior.rows[0].quest_id);
        await client.query("COMMIT");
        return { event:this.event(prior.rows[0]), quest:await this.playerQuest(client,questRow) };
      }
      const questRow = await this.questRow(client,x.appId,x.questId);
      if (questRow.app_user_id !== x.appUserId) throw new GameQuestConflictError("Quest does not belong to this player.");
      if (questRow.status !== "active") throw new GameQuestConflictError("Completed quests cannot receive more progress.");
      const objective = await client.query<{target_count:string}>(
        "SELECT target_count::text FROM social_game_quest_objectives WHERE app_id=$1 AND quest_code=$2 AND objective_code=$3",
        [x.appId,questRow.quest_code,x.objectiveCode],
      );
      if (!objective.rows[0]) throw new GameQuestConflictError("Objective was not found in this quest.");
      const inserted = await client.query<E>(
        `INSERT INTO social_game_quest_progress_events(app_id,event_id,quest_id,quest_code,app_user_id,objective_code,amount,idempotency_key,request_hash,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7::numeric,$8,$9,$10)
         RETURNING app_id,event_id,quest_id,quest_code,app_user_id,objective_code,amount::text,idempotency_key,request_hash,created_at`,
        [x.appId,x.eventId,x.questId,questRow.quest_code,x.appUserId,x.objectiveCode,x.amount,x.idempotencyKey,x.requestHash,x.now],
      );
      const updatedProgress = await client.query(
        `UPDATE social_game_quest_objective_progress
         SET progress_count=LEAST($4::numeric,progress_count+$5::numeric),updated_at=$6
         WHERE app_id=$1 AND quest_id=$2 AND objective_code=$3`,
        [x.appId,x.questId,x.objectiveCode,objective.rows[0].target_count,x.amount,x.now],
      );
      if (updatedProgress.rowCount !== 1) {
        throw new GameQuestConflictError("Player quest objective progress is missing.");
      }
      await client.query(
        `UPDATE social_game_player_quests q SET status='completed',completed_at=$3
         WHERE q.app_id=$1 AND q.quest_id=$2 AND q.status='active'
           AND NOT EXISTS (
             SELECT 1 FROM social_game_quest_objective_progress p
             JOIN social_game_quest_objectives o
               ON o.app_id=p.app_id AND o.quest_code=p.quest_code AND o.objective_code=p.objective_code
             WHERE p.app_id=q.app_id AND p.quest_id=q.quest_id AND p.progress_count<o.target_count
           )`,
        [x.appId,x.questId,x.now],
      );
      const updated = await this.questRow(client,x.appId,x.questId);
      await client.query("COMMIT");
      return { event:this.event(inserted.rows[0]!), quest:await this.playerQuest(client,updated) };
    } catch (error) {
      await this.rollback(client);
      if ((error as { code?: string }).code === "23505") throw new GameQuestConflictError("Quest progress idempotency key conflicts with an existing event.");
      throw error;
    } finally { client.release(); }
  }

  async getProgress(x: { appId: AppId; questCode: string; appUserId: AppUserId }): Promise<GamePlayerQuest | null> {
    const r = await this.pool.query<Q>(
      `SELECT app_id,quest_id,quest_code,app_user_id,status,started_at,completed_at
       FROM social_game_player_quests WHERE app_id=$1 AND quest_code=$2 AND app_user_id=$3`,
      [x.appId,x.questCode,x.appUserId],
    );
    if (!r.rows[0]) return null;
    return this.playerQuest(this.pool,r.rows[0]);
  }

  private async questRow(client: PoolClient, appId: AppId, questId: string): Promise<Q> {
    const r = await client.query<Q>(
      `SELECT app_id,quest_id,quest_code,app_user_id,status,started_at,completed_at
       FROM social_game_player_quests WHERE app_id=$1 AND quest_id=$2 FOR UPDATE`,[appId,questId],
    );
    if (!r.rows[0]) throw new GameQuestConflictError("Player quest was not found.");
    return r.rows[0];
  }

  private async playerQuest(db: Pool | PoolClient, row: Q): Promise<GamePlayerQuest> {
    const r = await db.query<P>(
      `SELECT o.objective_code,o.description,o.target_count::text,o.position,
              p.progress_count::text
       FROM social_game_quest_objectives o
       JOIN social_game_quest_objective_progress p
         ON p.app_id=o.app_id AND p.quest_code=o.quest_code AND p.objective_code=o.objective_code
       WHERE o.app_id=$1 AND o.quest_code=$2 AND p.quest_id=$3 ORDER BY o.position`,
      [row.app_id,row.quest_code,row.quest_id],
    );
    const objectives: GameQuestObjectiveProgress[] = r.rows.map(o => ({
      objectiveCode:o.objective_code,description:o.description,targetCount:o.target_count,
      position:o.position,progressCount:o.progress_count,completed:BigInt(o.progress_count)>=BigInt(o.target_count),
    }));
    return { appId:row.app_id as AppId,questId:row.quest_id,questCode:row.quest_code,
      appUserId:row.app_user_id as AppUserId,status:row.status,startedAt:row.started_at,
      completedAt:row.completed_at,objectives };
  }

  private async objectives(appId: AppId, questCode: string): Promise<readonly GameQuestObjective[]> {
    const r = await this.pool.query<O>(
      `SELECT objective_code,description,target_count::text,position
       FROM social_game_quest_objectives WHERE app_id=$1 AND quest_code=$2 ORDER BY position`,
      [appId,questCode],
    );
    return r.rows.map(o => ({ objectiveCode:o.objective_code,description:o.description,targetCount:o.target_count,position:o.position }));
  }
  private definition(r: D): Omit<GameQuestDefinition,"objectives"> {
    return { appId:r.app_id as AppId,questCode:r.quest_code,description:r.description,
      progressionTrackCode:r.progression_track_code,xpReward:r.xp_reward,rewardCode:r.reward_code,createdAt:r.created_at };
  }
  private event(r: E): GameQuestProgressEvent {
    return { appId:r.app_id as AppId,eventId:r.event_id,questId:r.quest_id,questCode:r.quest_code,
      appUserId:r.app_user_id as AppUserId,objectiveCode:r.objective_code,amount:r.amount,
      idempotencyKey:r.idempotency_key,createdAt:r.created_at };
  }
  private async rollback(client: PoolClient): Promise<void> {
    try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
  }
}
