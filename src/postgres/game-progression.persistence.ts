import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { GameProgressionRepository, GameProgressionTrack, GamePlayerProgress, GameProgressionEvent } from "../game-data/game-progression.types.js";
import { GameProgressionConflictError } from "../game-data/game-progression.types.js";

interface T extends QueryResultRow {
  app_id: string; track_code: string; level_thresholds: string[]; description: string; created_at: Date;
}
interface E extends QueryResultRow {
  app_id: string; event_id: string; track_code: string; app_user_id: string; amount_xp: string;
  idempotency_key: string; request_hash: string; metadata: Record<string, unknown>; created_at: Date;
}
interface P extends QueryResultRow {
  app_id: string; track_code: string; app_user_id: string; total_xp: string; level: number;
  current_threshold: string; next_threshold: string | null; updated_at: Date;
}

export class PostgresGameProgressionPersistence implements GameProgressionRepository {
  constructor(private readonly pool: Pool) {}

  async registerTrack(x: Omit<GameProgressionTrack,"createdAt"> & { now: Date }): Promise<GameProgressionTrack> {
    try {
      const r = await this.pool.query<T>(
        `INSERT INTO social_game_progression_tracks(app_id,track_code,level_thresholds,description,created_at)
         VALUES($1,$2,$3::numeric[],$4,$5)
         RETURNING app_id,track_code,level_thresholds::text[],description,created_at`,
        [x.appId,x.trackCode,x.levelThresholds,x.description,x.now],
      );
      return this.track(r.rows[0]!);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new GameProgressionConflictError("Progression track is already registered.");
      throw error;
    }
  }

  async getTrack(x: { appId: AppId; trackCode: string }): Promise<GameProgressionTrack> {
    const r = await this.pool.query<T>(
      `SELECT app_id,track_code,level_thresholds::text[],description,created_at
       FROM social_game_progression_tracks WHERE app_id=$1 AND track_code=$2`,
      [x.appId,x.trackCode],
    );
    if (!r.rows[0]) throw new GameProgressionConflictError("Progression track was not found.");
    return this.track(r.rows[0]);
  }

  async award(x: { appId: AppId; trackCode: string; appUserId: AppUserId; amountXp: string; idempotencyKey: string; requestHash: string; metadata: Readonly<Record<string,unknown>>; eventId: string; now: Date }): Promise<GameProgressionEvent> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`${x.appId}:${x.trackCode}:${x.idempotencyKey}`]);
      const prior = await client.query<E>(
        `SELECT app_id,event_id,track_code,app_user_id,amount_xp::text,idempotency_key,request_hash,metadata,created_at
         FROM social_game_progression_events WHERE app_id=$1 AND track_code=$2 AND idempotency_key=$3 FOR UPDATE`,
        [x.appId,x.trackCode,x.idempotencyKey],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== x.requestHash) throw new GameProgressionConflictError("Idempotency key was already used with a different progression request.");
        await client.query("COMMIT");
        return this.event(prior.rows[0]);
      }
      const inserted = await client.query<E>(
        `INSERT INTO social_game_progression_events(app_id,event_id,track_code,app_user_id,amount_xp,idempotency_key,request_hash,metadata,created_at)
         VALUES($1,$2,$3,$4,$5::numeric,$6,$7,$8::jsonb,$9)
         RETURNING app_id,event_id,track_code,app_user_id,amount_xp::text,idempotency_key,request_hash,metadata,created_at`,
        [x.appId,x.eventId,x.trackCode,x.appUserId,x.amountXp,x.idempotencyKey,x.requestHash,JSON.stringify(x.metadata),x.now],
      );
      await client.query("COMMIT");
      return this.event(inserted.rows[0]!);
    } catch (error) {
      await this.rollback(client);
      if ((error as { code?: string }).code === "23505") throw new GameProgressionConflictError("Progression event conflicts with an existing idempotency key.");
      throw error;
    } finally { client.release(); }
  }

  async getProgress(x: { appId: AppId; trackCode: string; appUserId: AppUserId }): Promise<GamePlayerProgress> {
    const r = await this.pool.query<P>(
      `SELECT t.app_id,t.track_code,$3::varchar AS app_user_id,
              COALESCE(p.total_xp,0)::text AS total_xp,
              current_level.level::int AS level,
              current_level.threshold::text AS current_threshold,
              next_level.threshold::text AS next_threshold,
              COALESCE(p.updated_at,to_timestamp(0)) AS updated_at
       FROM social_game_progression_tracks t
       LEFT JOIN social_game_player_progress p
         ON p.app_id=t.app_id AND p.track_code=t.track_code AND p.app_user_id=$3
       CROSS JOIN LATERAL (
         SELECT u.ord AS level,u.threshold
         FROM unnest(t.level_thresholds) WITH ORDINALITY AS u(threshold,ord)
         WHERE u.threshold <= COALESCE(p.total_xp,0)
         ORDER BY u.ord DESC LIMIT 1
       ) current_level
       LEFT JOIN LATERAL (
         SELECT u.threshold FROM unnest(t.level_thresholds) WITH ORDINALITY AS u(threshold,ord)
         WHERE u.ord=current_level.level+1 LIMIT 1
       ) next_level ON true
       WHERE t.app_id=$1 AND t.track_code=$2`,
      [x.appId,x.trackCode,x.appUserId],
    );
    const row = r.rows[0];
    if (!row) throw new GameProgressionConflictError("Progression track was not found.");
    const xpIntoLevel = (BigInt(row.total_xp) - BigInt(row.current_threshold)).toString();
    return {
      appId: row.app_id as AppId, trackCode: row.track_code, appUserId: row.app_user_id as AppUserId,
      totalXp: row.total_xp, level: row.level, xpIntoLevel,
      xpToNextLevel: row.next_threshold === null ? null : (BigInt(row.next_threshold) - BigInt(row.total_xp)).toString(),
      updatedAt: row.updated_at,
    };
  }

  async history(x: { appId: AppId; trackCode: string; appUserId: AppUserId; limit: number }): Promise<readonly GameProgressionEvent[]> {
    const r = await this.pool.query<E>(
      `SELECT app_id,event_id,track_code,app_user_id,amount_xp::text,idempotency_key,request_hash,metadata,created_at
       FROM social_game_progression_events
       WHERE app_id=$1 AND track_code=$2 AND app_user_id=$3
       ORDER BY created_at DESC,event_id DESC LIMIT $4`,
      [x.appId,x.trackCode,x.appUserId,x.limit],
    );
    return r.rows.map(row => this.event(row));
  }

  private track(row: T): GameProgressionTrack {
    return { appId: row.app_id as AppId, trackCode: row.track_code, levelThresholds: row.level_thresholds.map(String), description: row.description, createdAt: row.created_at };
  }
  private event(row: E): GameProgressionEvent {
    return { appId: row.app_id as AppId, eventId: row.event_id, trackCode: row.track_code,
      appUserId: row.app_user_id as AppUserId, amountXp: row.amount_xp, idempotencyKey: row.idempotency_key,
      metadata: row.metadata, createdAt: row.created_at };
  }
  private async rollback(client: PoolClient): Promise<void> {
    try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
  }
}
