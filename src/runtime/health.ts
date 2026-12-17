import type { Pool, PoolClient } from "pg";

export type SocialCoreHealthStatus = "ready" | "not_ready";

export interface SocialCoreHealthResult {
  readonly status: SocialCoreHealthStatus;
  readonly database: "up" | "down" | "unknown";
  readonly checkedAt: string;
}

const timeoutError = () => new Error("READINESS_TIMEOUT");

/** Minimal readiness probe with a server-side statement timeout and a hard client-side deadline. */
export class SocialCoreHealth {
  constructor(
    private readonly pool: Pick<Pool, "connect">,
    private readonly now: () => Date = () => new Date(),
    private readonly isClosed: () => boolean = () => false,
    private readonly trackOperation?: <T>(operation: () => Promise<T>) => Promise<T> | null,
    private readonly timeoutMs = 3_000,
  ) {
    if (typeof this.now !== "function") {
      throw new TypeError("Health check clock must be a function.");
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
      throw new TypeError("Health check timeout must be between 100 and 30000 milliseconds.");
    }
  }

  private checkedAt(): string {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new TypeError("Health check clock must return a valid Date.");
    }
    return new Date(value.getTime()).toISOString();
  }

  private acquireClient(deadline: number): Promise<PoolClient> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return Promise.reject(timeoutError());

    return new Promise<PoolClient>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(timeoutError());
      }, remaining);

      this.pool.connect().then(client => {
        if (settled) {
          // A connection that arrives after the deadline must never leak from the pool.
          client.release();
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(client);
      }, error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  private async probe(): Promise<boolean> {
    const deadline = Date.now() + this.timeoutMs;
    const client = await this.acquireClient(deadline);
    let released = false;
    let transactionStarted = false;

    const release = (error?: Error) => {
      if (released) return;
      released = true;
      client.release(error);
    };

    const query = async (text: string, values?: readonly unknown[]) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const error = timeoutError();
        release(error);
        throw error;
      }

      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      try {
        return await Promise.race([
          client.query(text, values as unknown[] | undefined),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              reject(timeoutError());
            }, remaining);
          }),
        ]);
      } catch (error) {
        if (timedOut) {
          // Destroy this checked-out connection to cancel any query still executing client-side.
          release(error instanceof Error ? error : timeoutError());
        }
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    try {
      await query("BEGIN");
      transactionStarted = true;
      const remaining = Math.max(1, deadline - Date.now());
      await query("SELECT set_config('statement_timeout', $1, true)", [`${remaining}ms`]);
      await query("SELECT 1");
      await query("COMMIT");
      transactionStarted = false;
      return true;
    } catch (error) {
      if (transactionStarted && !released) {
        try {
          await query("ROLLBACK");
        } catch (rollbackError) {
          release(rollbackError instanceof Error ? rollbackError : timeoutError());
        }
      }
      throw error;
    } finally {
      release();
    }
  }

  async check(): Promise<SocialCoreHealthResult> {
    let checkedAt: string;
    try {
      checkedAt = this.checkedAt();
    } catch {
      return { status: "not_ready", database: "unknown", checkedAt: new Date().toISOString() };
    }
    if (this.isClosed()) return { status: "not_ready", database: "unknown", checkedAt };
    try {
      const operation = () => this.probe();
      const result = this.trackOperation ? await this.trackOperation(operation) : await operation();
      if (result === null) return { status: "not_ready", database: "unknown", checkedAt };
      return { status: "ready", database: "up", checkedAt };
    } catch {
      return { status: "not_ready", database: "down", checkedAt };
    }
  }
}
