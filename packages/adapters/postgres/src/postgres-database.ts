import { Pool, type PoolConfig, type PoolClient } from "pg";
import type {
  DatabaseAdapter,
  QueryResult,
  SqlQuery,
  TenantTransaction,
  TransactionOptions,
} from "@social-core/core-foundation";

export interface PostgresDatabaseOptions extends PoolConfig {
  /** Injected pool is primarily useful for controlled tests and host-managed pools. */
  readonly pool?: Pool;
}

function assertAppId(appId: string): void {
  if (typeof appId !== "string" || appId.trim().length === 0) {
    throw new TypeError("A non-empty trusted appId is required for every transaction.");
  }
}

function normalizeQuery(query: SqlQuery): { text: string; values: unknown[] } {
  if (!query || typeof query.text !== "string" || query.text.trim().length === 0) {
    throw new TypeError("SQL query text must be a non-empty string.");
  }
  return { text: query.text, values: [...(query.values ?? [])] };
}

export class PostgresDatabase implements DatabaseAdapter {
  readonly #pool: Pool;
  readonly #ownsPool: boolean;

  constructor(options: PostgresDatabaseOptions) {
    const { pool, ...poolConfig } = options;
    this.#pool = pool ?? new Pool(poolConfig);
    this.#ownsPool = !pool;
  }

  async transaction<T>(
    appId: string,
    work: (transaction: TenantTransaction) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    assertAppId(appId);
    if (typeof work !== "function") throw new TypeError("Transaction callback is required.");

    const client = await this.#pool.connect();
    let began = false;
    let released = false;
    try {
      const isolation = options.isolationLevel ?? "read committed";
      const isolationSql = isolation === "read committed"
        ? "READ COMMITTED"
        : isolation === "repeatable read"
          ? "REPEATABLE READ"
          : isolation === "serializable"
            ? "SERIALIZABLE"
            : (() => { throw new TypeError("Unsupported transaction isolation level."); })();
      const accessSql = options.readOnly ? " READ ONLY" : "";
      await client.query(`BEGIN ISOLATION LEVEL ${isolationSql}${accessSql}`);
      began = true;

      // Transaction-local setting is automatically cleared by COMMIT/ROLLBACK,
      // preventing tenant context from leaking through pooled connections.
      await client.query("SELECT set_config('social.app_id', $1, true)", [appId]);

      const transaction: TenantTransaction = Object.freeze({
        appId,
        query: async <Row = Record<string, unknown>>(query: SqlQuery): Promise<QueryResult<Row>> => {
          const normalized = normalizeQuery(query);
          const result = await client.query(normalized.text, normalized.values);
          return {
            rows: result.rows as Row[],
            rowCount: result.rowCount ?? 0,
          };
        },
      });

      const result = await work(transaction);
      await client.query("COMMIT");
      began = false;
      return result;
    } catch (error) {
      if (began) {
        try {
          await client.query("ROLLBACK");
        } catch {
          client.release(error instanceof Error ? error : true);
          released = true;
          throw error;
        }
      }
      throw error;
    } finally {
      // If rollback itself failed, the client was already released as broken.
      if (began) {
        // The rollback path above resets began only after a successful rollback.
      }
      if (!released) client.release();
    }
  }

  async close(): Promise<void> {
    if (this.#ownsPool) await this.#pool.end();
  }
}
