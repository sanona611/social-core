import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { GameAchievementRepository, GameAchievementDefinition, GameAchievementUnlock } from "../game-data/game-achievement.types.js";
import { GameAchievementConflictError } from "../game-data/game-achievement.types.js";

interface D extends QueryResultRow {
  app_id: string; achievement_code: string; description: string;
  progression_track_code: string | null; minimum_total_xp: string | null;
  reward_code: string | null; created_at: Date;
}
interface U extends QueryResultRow {
  app_id: string; unlock_id: string; achievement_code: string; app_user_id: string;
  idempotency_key: string; request_hash: string; metadata: Record<string, unknown>; created_at: Date;
}
export class PostgresGameAchievementPersistence implements GameAchievementRepository {
  constructor(private readonly pool: Pool) {}

  async register(x: Omit<GameAchievementDefinition, "createdAt"> & { now: Date }): Promise<GameAchievementDefinition> {
    try {
      const r = await this.pool.query<D>(
        `INSERT INTO social_game_achievement_definitions(
           app_id,achievement_code,description,progression_track_code,minimum_total_xp,reward_code,created_at
         ) VALUES($1,$2,$3,$4,$5::numeric,$6,$7)
         RETURNING app_id,achievement_code,description,progression_track_code,minimum_total_xp::text,reward_code,created_at`,
        [x.appId,x.achievementCode,x.description,x.progressionTrackCode,x.minimumTotalXp,x.rewardCode,x.now],
      );
      return this.definition(r.rows[0]!);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new GameAchievementConflictError("Achievement code is already registered.");
      throw error;
    }
  }

  async get(x: { appId: AppId; achievementCode: string }): Promise<GameAchievementDefinition> {
    const r = await this.pool.query<D>(
      `SELECT app_id,achievement_code,description,progression_track_code,minimum_total_xp::text,reward_code,created_at
       FROM social_game_achievement_definitions WHERE app_id=$1 AND achievement_code=$2`,
      [x.appId,x.achievementCode],
    );
    if (!r.rows[0]) throw new GameAchievementConflictError("Achievement definition was not found.");
    return this.definition(r.rows[0]);
  }

  async unlock(x: {
    appId: AppId; achievementCode: string; appUserId: AppUserId; idempotencyKey: string;
    requestHash: string; metadata: Readonly<Record<string, unknown>>; unlockId: string; now: Date;
  }): Promise<GameAchievementUnlock> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        `${x.appId}:${x.achievementCode}:${x.appUserId}`,
      ]);
      const prior = await client.query<U>(
        `SELECT app_id,unlock_id,achievement_code,app_user_id,idempotency_key,request_hash,metadata,created_at
         FROM social_game_achievement_unlocks
         WHERE app_id=$1 AND achievement_code=$2 AND app_user_id=$3 FOR UPDATE`,
        [x.appId,x.achievementCode,x.appUserId],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].idempotency_key !== x.idempotencyKey || prior.rows[0].request_hash !== x.requestHash) {
          throw new GameAchievementConflictError("Achievement has already been unlocked with a different request.");
        }
        await client.query("COMMIT");
        return this.unlockModel(prior.rows[0]);
      }
      const inserted = await client.query<U>(
        `INSERT INTO social_game_achievement_unlocks(
           app_id,unlock_id,achievement_code,app_user_id,idempotency_key,request_hash,metadata,created_at
         ) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
         RETURNING app_id,unlock_id,achievement_code,app_user_id,idempotency_key,request_hash,metadata,created_at`,
        [x.appId,x.unlockId,x.achievementCode,x.appUserId,x.idempotencyKey,x.requestHash,JSON.stringify(x.metadata),x.now],
      );
      await client.query("COMMIT");
      return this.unlockModel(inserted.rows[0]!);
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
      if ((error as { code?: string }).code === "23505") throw new GameAchievementConflictError("Achievement idempotency key conflicts with an existing unlock.");
      throw error;
    } finally { client.release(); }
  }

  async getUnlock(x: { appId: AppId; achievementCode: string; appUserId: AppUserId }): Promise<GameAchievementUnlock | null> {
    const r = await this.pool.query<U>(
      `SELECT app_id,unlock_id,achievement_code,app_user_id,idempotency_key,request_hash,metadata,created_at
       FROM social_game_achievement_unlocks WHERE app_id=$1 AND achievement_code=$2 AND app_user_id=$3`,
      [x.appId,x.achievementCode,x.appUserId],
    );
    return r.rows[0] ? this.unlockModel(r.rows[0]) : null;
  }

  private definition(r: D): GameAchievementDefinition {
    return { appId:r.app_id as AppId, achievementCode:r.achievement_code, description:r.description,
      progressionTrackCode:r.progression_track_code, minimumTotalXp:r.minimum_total_xp,
      rewardCode:r.reward_code, createdAt:r.created_at };
  }
  private unlockModel(r: U): GameAchievementUnlock {
    return { appId:r.app_id as AppId, unlockId:r.unlock_id, achievementCode:r.achievement_code,
      appUserId:r.app_user_id as AppUserId, idempotencyKey:r.idempotency_key,
      metadata:r.metadata, createdAt:r.created_at };
  }
}
