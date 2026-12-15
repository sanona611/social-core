import type { Pool } from "pg";

/** Supply a dedicated pool/connection string from the consuming backend. */
export interface PostgresPersistenceOptions {
  readonly pool: Pool;
}
