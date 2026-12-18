import type { Pool, QueryResultRow } from "pg";
import type { AppId } from "../identity/identity.types.js";
import type { AppRegistration, AppRegistryPort } from "../app-registry/app-registry.types.js";
import { AppRegistryConflictError } from "../app-registry/app-registry.types.js";

interface AppRow extends QueryResultRow {
  app_id: string;
  slug: string;
  display_name: string;
  status: "active" | "suspended";
  created_at: Date;
  updated_at: Date;
}

function mapApp(row: AppRow): AppRegistration {
  return {
    appId: row.app_id as AppId,
    slug: row.slug,
    displayName: row.display_name,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Global application registry. Inject a dedicated control-plane pool, never a tenant pool. */
export class PostgresAppRegistryPersistence implements AppRegistryPort {
  constructor(private readonly pool: Pool) {}

  async findById(appId: AppId): Promise<AppRegistration | null> {
    const result = await this.pool.query<AppRow>(
      "SELECT * FROM social_apps WHERE app_id=$1", [appId],
    );
    return result.rows[0] ? mapApp(result.rows[0]) : null;
  }

  async findBySlug(slug: string): Promise<AppRegistration | null> {
    const result = await this.pool.query<AppRow>(
      "SELECT * FROM social_apps WHERE slug=$1", [slug],
    );
    return result.rows[0] ? mapApp(result.rows[0]) : null;
  }

  async create(app: AppRegistration): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO social_apps
          (app_id,slug,display_name,status,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [app.appId,app.slug,app.displayName,app.status,app.createdAt,app.updatedAt],
      );
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error &&
          (error as { code?: string }).code === "23505") {
        throw new AppRegistryConflictError("An application with this appId or slug already exists.");
      }
      throw error;
    }
  }

  async update(app: AppRegistration): Promise<void> {
    await this.pool.query(
      "UPDATE social_apps SET display_name=$2,status=$3,updated_at=$4 WHERE app_id=$1",
      [app.appId,app.displayName,app.status,app.updatedAt],
    );
  }

  async list(): Promise<readonly AppRegistration[]> {
    const result = await this.pool.query<AppRow>(
      "SELECT * FROM social_apps ORDER BY created_at,app_id",
    );
    return result.rows.map(mapApp);
  }
}
