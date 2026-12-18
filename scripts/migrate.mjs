import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import pg from "pg";

const { Pool } = pg;
const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations/", import.meta.url));
const LOCK_KEY = "social-core-schema-migrations-v1";
const mode = process.argv[2] ?? "up";
const baselineArg = process.argv.find((arg) => arg.startsWith("--baseline="));
const baselineVersion = baselineArg ? Number(baselineArg.slice("--baseline=".length)) : null;

function fail(message) {
  process.stderr.write(`Migration error: ${message}\n`);
  process.exitCode = 1;
}

function migrationVersion(filename) {
  const match = /^(\d{3})_[a-z0-9_]+\.sql$/.exec(filename);
  if (!match) throw new Error(`Invalid migration filename: ${filename}`);
  return Number(match[1]);
}

function checksum(sql) {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
}

function transactionBody(sql, filename) {
  let body = sql.trim();
  body = body.replace(/^BEGIN\s*;\s*/i, "");
  body = body.replace(/\s*COMMIT\s*;\s*$/i, "");
  return body;
}

async function loadMigrations() {
  const files = (await readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith(".sql")).sort();
  const migrations = [];
  let previous = 0;
  for (const filename of files) {
    const version = migrationVersion(filename);
    if (version !== previous + 1) throw new Error(`Migration sequence gap before ${filename}.`);
    previous = version;
    const sql = await readFile(join(MIGRATIONS_DIR, filename), "utf8");
    migrations.push({ version, filename, sql, checksum: checksum(sql), body: transactionBody(sql, filename) });
  }
  return migrations;
}

async function ensureHistoryTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS social_schema_migrations (
      version integer PRIMARY KEY CHECK (version > 0),
      filename text NOT NULL UNIQUE,
      checksum char(64) NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function readApplied(client) {
  const result = await client.query(
    "SELECT version, filename, checksum, applied_at FROM social_schema_migrations ORDER BY version",
  );
  return result.rows;
}

async function verifyApplied(migrations, applied) {
  const byVersion = new Map(migrations.map((item) => [item.version, item]));
  let expectedVersion = 1;
  for (const row of applied) {
    if (row.version !== expectedVersion) {
      throw new Error(`Migration history gap: expected version ${expectedVersion}, found ${row.version}.`);
    }
    expectedVersion += 1;
    const migration = byVersion.get(row.version);
    if (!migration) throw new Error(`Database contains unknown migration version ${row.version} (${row.filename}).`);
    if (migration.filename !== row.filename || migration.checksum !== row.checksum.trim()) {
      throw new Error(`Migration drift detected at version ${row.version}. Do not edit an applied migration; add a new migration.`);
    }
  }
}

async function baseline(client, migrations) {
  if (!Number.isInteger(baselineVersion) || baselineVersion < 1) {
    throw new Error("Use --baseline=<version> with an explicit positive migration version.");
  }
  const target = migrations.find((item) => item.version === baselineVersion);
  if (!target) throw new Error(`Baseline version ${baselineVersion} does not exist.`);
  const existing = await readApplied(client);
  if (existing.length) throw new Error("Cannot baseline a database that already has migration history.");
  const required = ["social_apps", "social_app_accounts", "social_sessions", "social_messages", "social_notification_outbox"];
  const check = await client.query(
    "SELECT name, to_regclass('public.' || name) IS NOT NULL AS present FROM unnest($1::text[]) AS name",
    [required],
  );
  const missing = check.rows.filter((row) => !row.present).map((row) => row.name);
  if (missing.length) throw new Error(`Refusing baseline; required schema markers are missing: ${missing.join(", ")}`);
  await client.query("BEGIN");
  try {
    for (const migration of migrations.filter((item) => item.version <= baselineVersion)) {
      await client.query(
        "INSERT INTO social_schema_migrations(version,filename,checksum) VALUES($1,$2,$3)",
        [migration.version, migration.filename, migration.checksum],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  process.stdout.write(`Baselined schema through migration ${baselineVersion}. This records history; it does not execute or prove those migrations.\n`);
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  if (!["up", "status", "baseline"].includes(mode)) throw new Error("Usage: npm run db:migrate [status|baseline -- --baseline=<version>]");
  const migrations = await loadMigrations();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const client = await pool.connect();
  let locked = false;
  try {
    if (mode !== "status") {
      await client.query("SELECT pg_advisory_lock(hashtext($1))", [LOCK_KEY]);
      locked = true;
    }
    if (mode === "status") {
      // Status is intentionally read-only. An uninitialized database has no
      // migration history yet, and inspecting it must not create that table.
      const history = await client.query(
        "SELECT to_regclass('public.social_schema_migrations') IS NOT NULL AS present",
      );
      const applied = history.rows[0].present ? await readApplied(client) : [];
      await verifyApplied(migrations, applied);
      const appliedVersions = new Set(applied.map((row) => row.version));
      const pending = migrations.filter((item) => !appliedVersions.has(item.version));
      for (const migration of migrations) {
        process.stdout.write(`${appliedVersions.has(migration.version) ? "applied" : "pending"} ${String(migration.version).padStart(3, "0")} ${migration.filename}\\n`);
      }
      process.stdout.write(`Applied: ${applied.length}; pending: ${pending.length}.\\n`);
      if (pending.length) process.exitCode = 2;
      return;
    }

    await ensureHistoryTable(client);
    if (mode === "baseline") {
      await baseline(client, migrations);
      return;
    }
    const applied = await readApplied(client);
    await verifyApplied(migrations, applied);
    const appliedVersions = new Set(applied.map((row) => row.version));
    const pending = migrations.filter((item) => !appliedVersions.has(item.version));
    for (const migration of pending) {
      await client.query("BEGIN");
      try {
        await client.query(migration.body);
        await client.query(
          "INSERT INTO social_schema_migrations(version,filename,checksum) VALUES($1,$2,$3)",
          [migration.version, migration.filename, migration.checksum],
        );
        await client.query("COMMIT");
        process.stdout.write(`Applied ${migration.filename}\n`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Failed applying ${migration.filename}: ${error instanceof Error ? error.message : "unknown error"}`, { cause: error });
      }
    }
    process.stdout.write(`Migration complete. Applied ${pending.length} new migration(s).\n`);
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [LOCK_KEY]);
    client.release();
    await pool.end();
  }
}

main().catch((error) => fail(error instanceof Error ? error.message : "unknown error"));
