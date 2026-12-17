import type { Pool, QueryResultRow } from "pg";
import type { AppId } from "../identity/identity.types.js";
import type { AppCapabilities, AppCapabilitiesPort } from "../app-capabilities/app-capabilities.types.js";

interface CapabilityRow extends QueryResultRow { capabilities: AppCapabilities; }

export class PostgresAppCapabilitiesPersistence implements AppCapabilitiesPort {
  constructor(private readonly pool: Pool) {}

  async getCapabilities(appId: AppId): Promise<AppCapabilities | null> {
    const result = await this.pool.query<CapabilityRow>(
      "SELECT capabilities FROM social_app_capabilities WHERE app_id=$1", [appId],
    );
    return result.rows[0]?.capabilities ?? null;
  }

  async updateCapabilities(
    appId: AppId,
    update: (current: AppCapabilities | null) => AppCapabilities,
    updatedAt: Date,
  ): Promise<AppCapabilities> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Serialize even the first write, when no row exists to lock with FOR UPDATE.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [appId]);
      const current = await client.query<CapabilityRow>(
        "SELECT capabilities FROM social_app_capabilities WHERE app_id=$1 FOR UPDATE", [appId],
      );
      const next = update(current.rows[0]?.capabilities ?? null);
      await client.query(
        `INSERT INTO social_app_capabilities(app_id,capabilities,updated_at)
         VALUES($1,$2::jsonb,$3)
         ON CONFLICT(app_id) DO UPDATE SET capabilities=EXCLUDED.capabilities,updated_at=EXCLUDED.updated_at`,
        [appId, JSON.stringify(next), updatedAt],
      );
      await client.query("COMMIT");
      return { ...next };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
