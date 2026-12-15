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

  async saveCapabilities(appId: AppId, capabilities: AppCapabilities, updatedAt: Date): Promise<void> {
    await this.pool.query(
      `INSERT INTO social_app_capabilities(app_id,capabilities,updated_at)
       VALUES($1,$2::jsonb,$3)
       ON CONFLICT(app_id) DO UPDATE SET capabilities=EXCLUDED.capabilities,updated_at=EXCLUDED.updated_at`,
      [appId, JSON.stringify(capabilities), updatedAt],
    );
  }
}
