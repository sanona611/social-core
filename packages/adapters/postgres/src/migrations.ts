import { createHash } from "node:crypto";
import type { Pool } from "pg";

export interface PostgresMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export interface MigrationStatus {
  readonly applied: readonly number[];
  readonly pending: readonly number[];
}

/** Ordered, checksum-verified migration runner with a PostgreSQL advisory lock. */
export class PostgresMigrationManager {
  constructor(
    private readonly pool: Pool,
    private readonly lockKey = "social-core-v2-migrations",
  ) {}

  async status(migrations: readonly PostgresMigration[]): Promise<MigrationStatus> {
    const ordered = [...migrations].sort((a, b) => a.version - b.version);
    this.validateSequence(ordered);
    const client = await this.pool.connect();
    try {
      await this.ensureHistory(client);
      const rows = await client.query<{ version: number; name: string; checksum: string }>(
        "SELECT version, name, checksum FROM social_core_schema_migrations ORDER BY version",
      );
      this.validateApplied(ordered, rows.rows);
      const applied = rows.rows.map((row) => Number(row.version));
      return {
        applied,
        pending: ordered.filter((migration) => !applied.includes(migration.version)).map((migration) => migration.version),
      };
    } finally {
      client.release();
    }
  }

  async migrate(migrations: readonly PostgresMigration[]): Promise<MigrationStatus> {
    const ordered = [...migrations].sort((a, b) => a.version - b.version);
    this.validateSequence(ordered);
    const client = await this.pool.connect();
    let locked = false;
    try {
      await client.query("SELECT pg_advisory_lock(hashtext($1))", [this.lockKey]);
      locked = true;
      await this.ensureHistory(client);
      const rows = await client.query<{ version: number; name: string; checksum: string }>(
        "SELECT version, name, checksum FROM social_core_schema_migrations ORDER BY version",
      );
      const applied = rows.rows;
      this.validateApplied(ordered, applied);

      for (const migration of ordered) {
        if (applied.some((row) => Number(row.version) === migration.version)) continue;
        await client.query("BEGIN");
        try {
          await client.query(migration.sql);
          await client.query(
            "INSERT INTO social_core_schema_migrations(version,name,checksum) VALUES($1,$2,$3)",
            [migration.version, migration.name, this.checksum(migration.sql)],
          );
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw new Error(`Migration ${migration.version} (${migration.name}) failed.`, { cause: error });
        }
      }
      return {
        applied: ordered.map((migration) => migration.version),
        pending: [],
      };
    } finally {
      try {
        if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [this.lockKey]);
      } finally {
        client.release();
      }
    }
  }

  private async ensureHistory(client: import("pg").PoolClient): Promise<void> {
    await client.query(`
      CREATE TABLE IF NOT EXISTS social_core_schema_migrations (
        version integer PRIMARY KEY CHECK (version > 0),
        name text NOT NULL UNIQUE,
        checksum char(64) NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  private validateSequence(migrations: readonly PostgresMigration[]): void {
    let expected = 1;
    for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
      if (!Number.isInteger(migration.version) || migration.version !== expected++) {
        throw new Error("Migration versions must be contiguous, unique, and start at 1.");
      }
      if (!migration.name.trim() || !migration.sql.trim()) throw new Error("Migration name and SQL are required.");
    }
  }

  private validateApplied(
    migrations: readonly PostgresMigration[],
    applied: readonly { version: number; name: string; checksum: string }[],
  ): void {
    const byVersion = new Map(migrations.map((migration) => [migration.version, migration]));
    let expected = 1;
    for (const row of applied) {
      const version = Number(row.version);
      if (version !== expected++) throw new Error(`Migration history gap: expected version ${expected - 1}.`);
      const migration = byVersion.get(version);
      if (!migration) throw new Error(`Database contains unknown migration version ${version}.`);
      if (migration.name !== row.name || this.checksum(migration.sql) !== row.checksum.trim()) {
        throw new Error(`Migration drift detected at version ${version}; applied migrations are immutable.`);
      }
    }
  }

  private checksum(sql: string): string {
    return createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
  }
}
