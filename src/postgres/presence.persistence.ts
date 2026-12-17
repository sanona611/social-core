import type { Pool, QueryResultRow } from "pg";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { PresencePort, PresencePrivacy, UserPresence } from "../presence/presence.types.js";

interface PresenceRow extends QueryResultRow {
  user_id: string;
  is_online: boolean;
  last_seen_at: Date | null;
}

export class PostgresPresencePersistence implements PresencePort {
  constructor(private readonly pool: Pool) {}

  async heartbeat(input: {
    appId: AppId; userId: AppUserId; sessionId: string; now: Date; expiresAt: Date;
  }): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO social_user_presence (app_id,user_id,last_seen_at,visibility,show_last_seen,updated_at)
         VALUES ($1,$2,$3,'friends',false,$3)
         ON CONFLICT (app_id,user_id) DO UPDATE
         SET last_seen_at=GREATEST(COALESCE(social_user_presence.last_seen_at, EXCLUDED.last_seen_at), EXCLUDED.last_seen_at),
             updated_at=GREATEST(social_user_presence.updated_at, EXCLUDED.updated_at)`,
        [input.appId, input.userId, input.now],
      );
      await client.query(
        `INSERT INTO social_presence_leases (app_id,user_id,session_id,expires_at,updated_at)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (app_id,user_id,session_id) DO UPDATE
         SET expires_at=GREATEST(social_presence_leases.expires_at, EXCLUDED.expires_at),
             updated_at=GREATEST(social_presence_leases.updated_at, EXCLUDED.updated_at)`,
        [input.appId, input.userId, input.sessionId, input.expiresAt, input.now],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async disconnect(input: { appId: AppId; userId: AppUserId; sessionId: string }): Promise<boolean> {
    const result = await this.pool.query(
      "DELETE FROM social_presence_leases WHERE app_id=$1 AND user_id=$2 AND session_id=$3",
      [input.appId, input.userId, input.sessionId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async setPrivacy(input: {
    appId: AppId; userId: AppUserId; privacy: PresencePrivacy; now: Date;
  }): Promise<PresencePrivacy> {
    await this.pool.query(
      `INSERT INTO social_user_presence (app_id,user_id,visibility,show_last_seen,updated_at)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (app_id,user_id) DO UPDATE
       SET visibility=EXCLUDED.visibility, show_last_seen=EXCLUDED.show_last_seen, updated_at=EXCLUDED.updated_at`,
      [input.appId, input.userId, input.privacy.visibility, input.privacy.showLastSeen, input.now],
    );
    return input.privacy;
  }

  async getPresence(input: {
    appId: AppId; viewerId: AppUserId; targetId: AppUserId; now: Date;
  }): Promise<UserPresence | null> {
    const result = await this.pool.query<PresenceRow>(
      `SELECT p.user_id,
              EXISTS (
                SELECT 1 FROM social_presence_leases l
                WHERE l.app_id=p.app_id AND l.user_id=p.user_id AND l.expires_at > $4
              ) AS is_online,
              CASE WHEN p.show_last_seen THEN p.last_seen_at ELSE NULL END AS last_seen_at
       FROM social_user_presence p
       WHERE p.app_id=$1 AND p.user_id=$3
         AND (
           $2=$3 OR p.visibility='everyone'
           OR (p.visibility='friends' AND EXISTS (
             SELECT 1 FROM social_friendships f
             WHERE f.app_id=p.app_id AND f.status='accepted'
               AND ((f.requester_id=$2 AND f.addressee_id=$3)
                 OR (f.requester_id=$3 AND f.addressee_id=$2))
           ))
         )
         AND (
           $2=$3 OR NOT EXISTS (
             SELECT 1 FROM social_user_blocks b
             WHERE b.app_id=p.app_id
               AND ((b.blocker_id=$2 AND b.blocked_id=$3)
                 OR (b.blocker_id=$3 AND b.blocked_id=$2))
           )
         )`,
      [input.appId, input.viewerId, input.targetId, input.now],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      appId: input.appId,
      userId: row.user_id as AppUserId,
      status: row.is_online ? "online" : "offline",
      lastSeenAt: row.is_online ? null : row.last_seen_at,
    };
  }

  async listFriendsPresence(input: {
    appId: AppId; viewerId: AppUserId; limit: number; now: Date;
  }): Promise<readonly UserPresence[]> {
    const result = await this.pool.query<PresenceRow>(
      `SELECT p.user_id,
              EXISTS (
                SELECT 1 FROM social_presence_leases l
                WHERE l.app_id=p.app_id AND l.user_id=p.user_id AND l.expires_at > $4
              ) AS is_online,
              CASE WHEN p.show_last_seen THEN p.last_seen_at ELSE NULL END AS last_seen_at
       FROM social_friendships f
       JOIN social_user_presence p
         ON p.app_id=f.app_id
        AND p.user_id=CASE WHEN f.requester_id=$2 THEN f.addressee_id ELSE f.requester_id END
       WHERE f.app_id=$1 AND f.status='accepted'
         AND (f.requester_id=$2 OR f.addressee_id=$2)
         AND (p.visibility='everyone' OR p.visibility='friends')
         AND NOT EXISTS (
           SELECT 1 FROM social_user_blocks b
           WHERE b.app_id=p.app_id
             AND ((b.blocker_id=$2 AND b.blocked_id=p.user_id)
               OR (b.blocker_id=p.user_id AND b.blocked_id=$2))
         )
       ORDER BY f.updated_at DESC
       LIMIT $3`,
      [input.appId, input.viewerId, input.limit, input.now],
    );
    return result.rows.map(row => ({
      appId: input.appId,
      userId: row.user_id as AppUserId,
      status: row.is_online ? "online" : "offline",
      lastSeenAt: row.is_online ? null : row.last_seen_at,
    }));
  }

  async pruneExpiredLeases(input: { now?: Date; limit?: number } = {}): Promise<number> {
    const now = input.now ?? new Date();
    const limit = input.limit ?? 1000;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10000) throw new RangeError("limit must be between 1 and 10000");
    const result = await this.pool.query(
      `WITH expired AS (
         SELECT app_id,user_id,session_id FROM social_presence_leases
         WHERE expires_at <= $1
         ORDER BY expires_at
         FOR UPDATE SKIP LOCKED
         LIMIT $2
       )
       DELETE FROM social_presence_leases l
       USING expired e
       WHERE l.app_id=e.app_id AND l.user_id=e.user_id AND l.session_id=e.session_id`,
      [now, limit],
    );
    return result.rowCount ?? 0;
  }
}
