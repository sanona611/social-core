import type { Pool, QueryResultRow } from "pg";
import type { AppId, AppUserId } from "../identity/identity.types.js";
import type { GameDataCollectionDocument, GameDataCollectionRepository } from "../game-data/game-data-collection.types.js";

interface CollectionRow extends QueryResultRow {
  app_id: string; app_user_id: string; collection_name: string; document_id: string;
  schema_version: number; data: Record<string, unknown>; version: string | number;
  created_at: Date; updated_at: Date;
}

/** Tenant-scoped PostgreSQL storage with atomic optimistic concurrency. */
export class PostgresGameDataCollectionPersistence implements GameDataCollectionRepository {
  constructor(private readonly pool: Pool) {}

  async getDocument(input: { appId: AppId; appUserId: AppUserId; collection: string; documentId: string }): Promise<GameDataCollectionDocument | null> {
    const result = await this.pool.query<CollectionRow>(
      `SELECT app_id, app_user_id, collection_name, document_id, schema_version, data, version, created_at, updated_at
       FROM social_game_data_collection_documents
       WHERE app_id=$1 AND app_user_id=$2 AND collection_name=$3 AND document_id=$4`,
      [input.appId, input.appUserId, input.collection, input.documentId],
    );
    return result.rows[0] ? this.map(result.rows[0]) : null;
  }

  async putDocument(input: {
    appId: AppId; appUserId: AppUserId; collection: string; documentId: string;
    schemaVersion: number; data: Readonly<Record<string, unknown>>; expectedVersion: number; now: Date;
  }): Promise<GameDataCollectionDocument | null> {
    const result = input.expectedVersion === 0
      ? await this.pool.query<CollectionRow>(
          `INSERT INTO social_game_data_collection_documents
           (app_id, app_user_id, collection_name, document_id, schema_version, data, version, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,1,$7,$7)
           ON CONFLICT (app_id, app_user_id, collection_name, document_id) DO NOTHING
           RETURNING app_id, app_user_id, collection_name, document_id, schema_version, data, version, created_at, updated_at`,
          [input.appId, input.appUserId, input.collection, input.documentId, input.schemaVersion, JSON.stringify(input.data), input.now],
        )
      : await this.pool.query<CollectionRow>(
          `UPDATE social_game_data_collection_documents
           SET schema_version=$5, data=$6::jsonb, version=version+1, updated_at=$7
           WHERE app_id=$1 AND app_user_id=$2 AND collection_name=$3 AND document_id=$4 AND version=$8
           RETURNING app_id, app_user_id, collection_name, document_id, schema_version, data, version, created_at, updated_at`,
          [input.appId, input.appUserId, input.collection, input.documentId, input.schemaVersion, JSON.stringify(input.data), input.now, input.expectedVersion],
        );
    return result.rows[0] ? this.map(result.rows[0]) : null;
  }

  async listDocuments(input: { appId: AppId; appUserId: AppUserId; collection: string; afterId: string | null; limit: number }): Promise<readonly GameDataCollectionDocument[]> {
    const result = await this.pool.query<CollectionRow>(
      `SELECT app_id, app_user_id, collection_name, document_id, schema_version, data, version, created_at, updated_at
       FROM social_game_data_collection_documents
       WHERE app_id=$1 AND app_user_id=$2 AND collection_name=$3 AND ($4::varchar IS NULL OR document_id > $4)
       ORDER BY document_id ASC LIMIT $5`,
      [input.appId, input.appUserId, input.collection, input.afterId, input.limit],
    );
    return result.rows.map(row => this.map(row));
  }

  private map(row: CollectionRow): GameDataCollectionDocument {
    return {
      appId: row.app_id as AppId, appUserId: row.app_user_id as AppUserId,
      collection: row.collection_name, documentId: row.document_id,
      schemaVersion: row.schema_version, data: row.data, version: Number(row.version),
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}
