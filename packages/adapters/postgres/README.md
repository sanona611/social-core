# SocialCore PostgreSQL Adapter

Independent PostgreSQL implementation of the Core `DatabaseAdapter` contract.

## Install and build

Requires Node.js 20+ and PostgreSQL 14+.

```bash
cd packages/core && npm install && npm test
cd ../adapters/postgres && npm install && npm test
```

## Usage

```ts
import { PostgresDatabase } from "@social-core/postgres";

const database = new PostgresDatabase({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
});

const profile = await database.transaction("my-game", async (tx) => {
  const result = await tx.query({
    text: "SELECT user_id, display_name FROM social_profiles WHERE app_id = $1 AND user_id = $2",
    values: [tx.appId, "user-123"],
  });
  return result.rows[0] ?? null;
});

await database.close();
```

## Isolation rules

- Every transaction requires a trusted, non-empty `appId`; never read it from an untrusted request body.
- The adapter sets `social.app_id` using transaction-local PostgreSQL `set_config(..., true)` before user work begins.
- The setting is cleared automatically by commit or rollback, so pooled connections do not retain tenant context.
- Repositories must include `app_id = $n` in tenant-owned SQL and pass `tx.appId`; the adapter does not attempt unsafe SQL rewriting.
- PostgreSQL Row-Level Security can provide defense in depth. Policies should compare `app_id` with `current_setting('social.app_id', true)` and use restrictive roles.
- Parameterize all user-controlled values. Identifiers and SQL fragments must come from trusted static code.
- Transactions own one checked-out connection and always commit or roll back before release.

## Pool ownership

A pool created from connection options is owned and closed by the adapter. An injected pool remains host-owned and is not closed by `database.close()`.

## Initial schema and RLS

The package exports `INITIAL_POSTGRES_MIGRATIONS`, matching the immutable SQL file at `migrations/001_initial_schema.sql`. The baseline creates `social_profiles` with the composite key `(app_id, user_id)`, enables and forces row-level security, and installs a policy that filters both reads and writes using the transaction-local `social.app_id` setting.

Use a non-superuser application role. PostgreSQL superusers always bypass RLS; table owners also bypass it unless `FORCE ROW LEVEL SECURITY` is enabled. Keep migration credentials separate from the restricted runtime role. Grant the runtime role only the table privileges required by the enabled modules.

## Migrations

`PostgresMigrationManager` accepts an ordered list of versioned SQL migrations. It serializes runners with a PostgreSQL advisory lock, applies each migration transactionally, records SHA-256 checksums, and refuses unknown versions, history gaps, or edits to applied migrations. Applied migration files must remain immutable.

## Integration tests

The adapter test suite includes unit tests and a real PostgreSQL RLS integration test. The integration test applies the baseline migration, creates a restricted role, verifies cross-app reads and writes are blocked, checks transaction-local tenant context is cleared when a pooled connection is reused, and detects migration drift.

Set `POSTGRES_TEST_URL` to a disposable PostgreSQL database URL before running `npm test`. The GitHub Actions workflow starts PostgreSQL 16 automatically. Never point this test at production data.
