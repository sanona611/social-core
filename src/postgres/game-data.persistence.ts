import type { Pool, QueryResultRow } from "pg";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { PlayerGameData, PlayerGameDataDocument, PlayerGameDataRepository } from "../game-data/game-data.types.js";
import { InvalidGameDataInputError } from "../game-data/game-data.types.js";

interface PlayerGameDataRow extends QueryResultRow {
  app_id: string;
  app_user_id: string;
  data: PlayerGameDataDocument;
  version: string | number;
  created_at: Date;
  updated_at: Date;
}

/** PostgreSQL JSONB persistence for the simple player save document. */
export class PostgresGameDataPersistence implements PlayerGameDataRepository {
  constructor(private readonly pool: Pool) {}

  async findPlayerData(input: { readonly appId: AppId; readonly appUserId: AppUserId }): Promise<PlayerGameData | null> {
    const result = await this.pool.query<PlayerGameDataRow>(
      `SELECT app_id, app_user_id, data, version, created_at, updated_at
       FROM social_player_game_data WHERE app_id=$1 AND app_user_id=$2`,
      [input.appId, input.appUserId],
    );
    return result.rows[0] ? this.map(result.rows[0]) : null;
  }

  async mergePlayerData(input: {
    readonly appId: AppId;
    readonly appUserId: AppUserId;
    readonly patch: PlayerGameDataDocument;
    readonly now: Date;
  }): Promise<PlayerGameData> {
    const result = await this.pool.query<PlayerGameDataRow>(
      `INSERT INTO social_player_game_data(app_id, app_user_id, data, version, created_at, updated_at)
       SELECT $1,$2,$3::jsonb,1,$4,$4
       WHERE octet_length(($3::jsonb)::text) <= 16384
       ON CONFLICT(app_id,app_user_id) DO UPDATE
       SET data = social_player_game_data.data || EXCLUDED.data,
           version = social_player_game_data.version + 1,
           updated_at = EXCLUDED.updated_at
       WHERE octet_length((social_player_game_data.data || EXCLUDED.data)::text) <= 16384
       RETURNING app_id, app_user_id, data, version, created_at, updated_at`,
      [input.appId, input.appUserId, JSON.stringify(input.patch), input.now],
    );
    if (!result.rows[0]) throw new InvalidGameDataInputError("The merged player game data document exceeds 16384 bytes.");
    return this.map(result.rows[0]);
  }

  private map(row: PlayerGameDataRow): PlayerGameData {
    return {
      appId: row.app_id as AppId,
      appUserId: row.app_user_id as AppUserId,
      data: row.data ?? {},
      version: Number(row.version),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
