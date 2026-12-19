import type { Pool, QueryResultRow } from "pg";
import type { AppId } from "../identity/identity.types.js";
import type { GameDataSchema, GameDataSchemaRepository, GameDataSchemaVersion } from "../game-data/game-data-schema.types.js";

interface SchemaVersionRow extends QueryResultRow {
  app_id: string;
  collection_name: string;
  schema_version: number;
  schema_document: GameDataSchema;
  created_at: Date;
}

/** PostgreSQL persistence for immutable, tenant-scoped schema versions. */
export class PostgresGameDataSchemaPersistence implements GameDataSchemaRepository {
  constructor(private readonly pool: Pool) {}

  async createSchemaVersion(input: GameDataSchemaVersion): Promise<GameDataSchemaVersion> {
    try {
      const result = await this.pool.query<SchemaVersionRow>(
      `INSERT INTO social_game_data_schema_versions
         (app_id, collection_name, schema_version, schema_document, created_at)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       RETURNING app_id, collection_name, schema_version, schema_document, created_at`,
      [input.appId, input.collection, input.version, JSON.stringify(input.schema), input.createdAt],
    );
      return this.map(result.rows[0]!);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "23505") {
        const { GameDataSchemaConflictError } = await import("../game-data/game-data-schema.types.js");
        throw new GameDataSchemaConflictError();
      }
      throw error;
    }
  }

  async getSchemaVersion(input: {
    readonly appId: AppId;
    readonly collection: string;
    readonly version: number;
  }): Promise<GameDataSchemaVersion | null> {
    const result = await this.pool.query<SchemaVersionRow>(
      `SELECT app_id, collection_name, schema_version, schema_document, created_at
       FROM social_game_data_schema_versions
       WHERE app_id=$1 AND collection_name=$2 AND schema_version=$3`,
      [input.appId, input.collection, input.version],
    );
    return result.rows[0] ? this.map(result.rows[0]) : null;
  }

  private map(row: SchemaVersionRow): GameDataSchemaVersion {
    return {
      appId: row.app_id as AppId,
      collection: row.collection_name,
      version: Number(row.schema_version),
      schema: row.schema_document,
      createdAt: row.created_at,
    };
  }
}
