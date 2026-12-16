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
    private readonly timeoutMs = 3_000,
  ) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
      throw new TypeError("Health check timeout must be between 100 and 30000 milliseconds.");
    }
  }

  async check(): Promise<SocialCoreHealthResult> {
    const checkedAt = this.now().toISOString();
    if (this.isClosed()) return { status: "not_ready", database: "unknown", checkedAt };
    try {
      const query = async () => {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            this.pool.query("SELECT 1"),
            new Promise<never>((_resolve, reject) => {
              timeout = setTimeout(() => reject(new Error("READINESS_TIMEOUT")), this.timeoutMs);
            }),
          ]);
          return true;
        } finally {
          if (timeout) clearTimeout(timeout);
        }
      };
      const result = this.trackOperation ? await this.trackOperation(query) : await query();
      if (result === null) return { status: "not_ready", database: "unknown", checkedAt };
      return { status: "ready", database: "up", checkedAt };
    } catch {
      return { status: "not_ready", database: "down", checkedAt };
    }
  }
}
