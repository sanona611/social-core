import type { Pool } from "pg";

export type SocialCoreHealthStatus = "ready" | "not_ready";

export interface SocialCoreHealthResult {
  readonly status: SocialCoreHealthStatus;
  readonly database: "up" | "down" | "unknown";
  readonly checkedAt: string;
}

/** Minimal readiness probe. It intentionally never returns driver errors or connection details. */
export class SocialCoreHealth {
  constructor(
    private readonly pool: Pick<Pool, "query">,
    private readonly now: () => Date = () => new Date(),
    private readonly isClosed: () => boolean = () => false,
    private readonly trackOperation?: <T>(operation: () => Promise<T>) => Promise<T> | null,
  ) {}

  async check(): Promise<SocialCoreHealthResult> {
    const checkedAt = this.now().toISOString();
    if (this.isClosed()) return { status: "not_ready", database: "unknown", checkedAt };
    try {
      const query = () => this.pool.query("SELECT 1").then(() => true);
      const result = this.trackOperation ? await this.trackOperation(query) : await query();
      if (result === null) return { status: "not_ready", database: "unknown", checkedAt };
      return { status: "ready", database: "up", checkedAt };
    } catch {
      return { status: "not_ready", database: "down", checkedAt };
    }
  }
}
