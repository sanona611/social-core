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
  ) {}

  async check(): Promise<SocialCoreHealthResult> {
    const checkedAt = this.now().toISOString();
    if (this.isClosed()) return { status: "not_ready", database: "unknown", checkedAt };
    try {
      await this.pool.query("SELECT 1");
      return { status: "ready", database: "up", checkedAt };
    } catch {
      return { status: "not_ready", database: "down", checkedAt };
    }
  }
}
