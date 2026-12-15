# SocialCore

Game-agnostic, multi-application social platform core.

## Foundation

- App registry and app-local account identity contracts.
- Optional cross-app identity linking with paired, single-use ownership proofs.
- Explicit permission-scoped consent (default deny).
- Append-only audit service with per-app SHA-256 hash chaining.
- PostgreSQL persistence adapters for app registry, identity linking, consent, and audit.

## PostgreSQL setup

Requires PostgreSQL 14+ and Node.js 20+.

Apply all schema migrations in order using a migration role:

```bash
for migration in migrations/001_initial_social_core.sql migrations/002_tenant_security.sql migrations/003_authentication_sessions.sql; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$migration" || exit 1
done
```

Create a `pg.Pool` in the consuming backend and pass it to `PostgresPersistence`:

```ts
import { Pool } from "pg";
import { PostgresPersistence } from "@social-core/core/postgres";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const persistence = new PostgresPersistence(pool);
```

The consuming application must create its app-local account rows in `social_app_accounts` as part of its account provisioning transaction. Identity linking only links existing app accounts; it does not create game accounts.

Use a separate migration/owner role and a restricted runtime role. The runtime role needs only the operations required by the adapter. In particular, do not grant UPDATE or DELETE on `social_audit_events`; audit events are protected by a database trigger and should be append-only. Protect database credentials, backups, and migration execution separately.

## Tenant database security

Per-application PostgreSQL row-level security and role provisioning are documented in [Tenant database security](docs/tenant-security.md). Apply migrations 002 and 003 after the initial schema. Migration 003 creates the authentication session and refresh-token tables. Provision a distinct restricted LOGIN role for each app. Keep the SocialCore service connection separate and trusted.

## Important boundaries

- Run migrations before using the persistence adapter.
- The adapter does not implement authentication or ownership-proof verification. Supply a production proof verifier separately.
- Authorization and app-status checks remain server responsibilities and must be applied before invoking cross-app operations.
- Hash chains are tamper-evident, not tamper-proof. Protect backups and periodically verify/export chain checkpoints independently.
- Audit metadata must never contain credentials, tokens, request bodies, message contents, or moderation evidence.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

The test suite has two layers: `npm test` type-checks contract assertions and runs runtime tests matching `tests/**/*.test.ts`; `npm run test:postgres` runs the PostgreSQL integration suite directly. Configure `DATABASE_URL` to a dedicated test database before running integration tests. The PostgreSQL suite writes test records and should never target a production database. The tenant RLS suite additionally requires `SOCIAL_CORE_ADMIN_DATABASE_URL` pointing to the same dedicated test database through a PostgreSQL superuser connection; it creates temporary tenant roles and exercises `SET SESSION AUTHORIZATION`. Keep this variable unset for ordinary runs that do not have a dedicated admin test connection.
