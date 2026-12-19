# SocialCore

**Reusable, multi-tenant social infrastructure for games and applications.**

SocialCore is a server-side TypeScript library that provides app-scoped identity, authentication, social graph, messaging, presence, notifications, moderation, and authorization primitives backed by PostgreSQL.

It is designed to be embedded in an existing backend. SocialCore is **not** a hosted service, standalone HTTP server, frontend SDK, or complete application. The host application owns HTTP routes, TLS, deployment, provider configuration, operational access control, and user experience.

## What it provides

- **Application isolation** — app-local accounts, provider identities, sessions, friendships, conversations, and social data. Identities and social relationships are not shared across consuming applications.
- **Authentication** — session and refresh-token lifecycle, refresh-token rotation and reuse detection, Google OpenID Connect ID-token verification, Telegram Mini App initData verification, and extensible provider-verifier contracts.
- **Authorization** — app-scoped RBAC with explicit permissions and default-deny evaluation; verified request contexts and framework-neutral request guards.
- **Friendships and messaging** — friend requests, blocking, private conversations restricted by friendship policy, idempotent message sends, cursor-based history, per-user history clearing, and read receipts.
- **Presence** — multi-session presence leases, friend-aware visibility, block-aware privacy, and configurable last-seen visibility.
- **Notifications** — app-scoped inbox and preferences, read receipts, transactional outbox, leased worker processing, retries, and dead-letter operations.
- **Moderation** — reports, review workflows, immutable message evidence, reversible enforcement actions, and user appeals.
- **Game Data** — opt-in, app-scoped player saves and schema-validated collections with optimistic concurrency, bounded pagination, and declared scalar equality queries. Catalog, inventory ownership, virtual-currency wallet ledger, trusted reward grants, trusted XP progression, unlockable achievements, multi-objective quests, timed seasons and events, event leaderboards, and trusted live-event operations with participant limits, immutable event settlement snapshots, and idempotent leaderboard rewards are available.
- **Platform controls** — per-app capability flags, PostgreSQL-backed distributed rate limiting, bounded maintenance operations, readiness checks, and graceful runtime shutdown.
- **Auditability** — append-only, per-app SHA-256 hash-chained audit records.

The library includes PostgreSQL persistence adapters and numbered SQL migrations. Redis and object storage are not required by the core implementation.

## Requirements

- Node.js 20 or later
- PostgreSQL 14 or later
- A backend environment where database credentials and provider secrets can remain server-side

## Installation

The GitHub repository is public. The package is not currently published to the npm registry; install it directly from Git:

~~~bash
npm install git+https://github.com/sanona611/social-core.git#main
~~~

The package's prepare script builds the TypeScript output during installation. For reproducible deployments, pin a reviewed commit SHA instead of tracking main.

## Quick start

### 1. Configure the database

Set a PostgreSQL connection string in the backend environment:

~~~bash
export DATABASE_URL="postgresql://<user>:<password>@<host>:5432/<database>"
~~~

Use a dedicated migration connection with the privileges required by the migrations. Do not put database credentials in client-side code or commit them to source control.

### 2. Apply migrations

Run the migrations before starting the application:

~~~bash
npm run db:migrate
npm run db:migrate:status
~~~

The migration runner applies numbered migrations in order, records their filenames and SHA-256 checksums, and serializes concurrent migration runs with a PostgreSQL advisory lock. The status command is read-only and reports pending migrations or checksum drift.

If a database was migrated manually in the past, do not run baseline mode until the existing schema has been independently inspected. Baseline records migration history; it does not apply migrations or prove that the schema is complete. See the migration guidance below.

### 3. Create a runtime in your backend

~~~ts
import { createSocialCoreFromConnectionString } from "@social-core/core";

const social = createSocialCoreFromConnectionString({
  connectionString: process.env.DATABASE_URL!,
});

// Use the runtime from trusted server-side code.
// During process shutdown:
await social.close();
~~~

The runtime owns the pool it creates and closes it from social.close(). If you provide an externally managed pool through createSocialCore, the host remains responsible for closing that pool.

### 4. Authenticate requests at the backend boundary

Resolve the application ID from trusted server routing or server configuration. Do not accept an authoritative app ID or actor identity from an untrusted request body, query parameter, or header.

~~~ts
const context = await social.authenticateRequest({
  appId: appIdFromTrustedHostMapping,
  accessToken: bearerToken,
});

if (!context) {
  throw new UnauthorizedError();
}

const { appId, appUserId, sessionId } = context.principal;

await social.messaging.listConversations({
  appId,
  appUserId,
});
~~~

The returned context is an immutable in-process server object, not a client credential. Keep it within the request lifecycle. Prefer the runtime.client facade for tenant-facing operations; it authenticates the bearer token, checks the relevant permission, and derives actor identifiers from the verified principal.

## Authentication providers

### Google OpenID Connect

The Google adapter verifies ID-token signatures against Google's remote JWKS, restricts the signing algorithm to RS256, validates issuer and audience, and requires the expected identity, time, and nonce claims. Configure the OAuth client ID and issuer for each app/provider registration.

Generate a cryptographically random nonce for every authentication attempt and consume it atomically on the server. Migration 017 provides the PostgreSQL-backed one-time nonce store and runtime nonce issuance helper.

### Telegram Mini App

Pass the original raw Telegram.WebApp.initData string to the verifier. Do not trust initDataUnsafe. The verifier checks the HMAC-SHA-256 signature, freshness, duplicate parameters, and user ID. Keep the bot token on the server.

For replay protection, use verifyOnce with a shared atomic replay store; the PostgreSQL adapter provides this after migration 004. The synchronous verify method validates authenticity and freshness but does not prevent replay.

### Custom providers

Custom verifiers are security-sensitive adapters. They must validate the provider's signature, allowed algorithm, trusted key source, and token format. SocialCore then validates the configured issuer, audience, nonce, subject, and time claims. Provider identities are mapped only to accounts inside the selected app.

## Core security model

- **App-scoped identity:** each app has its own accounts and provider-subject mappings. SocialCore does not merge accounts or resolve identities across apps.
- **Trusted actor context:** derive app and actor identifiers from trusted host routing and a verified SocialCore session. Never trust client-supplied actor IDs.
- **Tenant isolation:** PostgreSQL row-level security and restricted per-app database roles are documented in the tenant security guide. Apply migrations and provision roles before enabling the relevant RLS setup.
- **Default-deny authorization:** assign explicit app-scoped roles and permissions. Grant only the permissions required by each role.
- **Server-only runtime:** keep runtime services, persistence adapters, database pools, provider secrets, and privileged administration APIs inside trusted backend code.
- **Audit limitations:** hash chaining makes changes tamper-evident, not tamper-proof. A database owner or superuser can alter the chain; protect backups and maintain independent external checkpoints.
- **Host responsibilities:** the host application remains responsible for HTTP input validation, TLS, CSRF policy where applicable, trusted proxy configuration, route-level policy, resource ownership checks, and operator-route protection.

The lower-level service properties, persistence adapters, and database pools are trusted in-process APIs. They do not independently prove that supplied actor identifiers came from an authenticated principal. Do not expose them directly to tenant clients or untrusted extensions.

## Runtime and operations

SocialCore provides a readiness check through social.health.check(), managed notification outbox processing, bounded maintenance operations, and graceful shutdown. It does not provide an HTTP server, liveness endpoint, metrics exporter, logging backend, tracing collector, deployment manifests, or hosted alerting service. Integrate these at the host-application level.

Notification delivery is at-least-once, not exactly-once. Delivery handlers should use the outbox event ID or event key as the downstream provider's idempotency key. Keep dead-letter inspection and replay behind operator-only backend access.

## Development

Clone the repository and install dependencies:

~~~bash
git clone https://github.com/sanona611/social-core.git
cd social-core
npm install
~~~

Run the standard checks:

~~~bash
npm run typecheck
npm test
npm run build
~~~

The standard test command runs the TypeScript contract checks and runtime tests. PostgreSQL integration tests are separate:

~~~bash
DATABASE_URL="<dedicated-test-database-url>" npm run test:postgres
~~~

The PostgreSQL test suite writes test data. Use a dedicated disposable test database, never a production database. The tenant RLS integration tests additionally require SOCIAL_CORE_ADMIN_DATABASE_URL pointing to the same test database through a PostgreSQL superuser connection; leave it unset for ordinary test runs.

## Documentation

| Document | Scope |
|---|---|
| [Game Data architecture](docs/GAME_DATA_ARCHITECTURE.md) | Progressive player saves, storage boundaries, tenant isolation, and future game-domain modules |
| [Game Data schemas and collections](docs/GAME_DATA_SCHEMA_COLLECTIONS.md) | Immutable schema versions, validated collection documents, concurrency, and pagination |
| [Game Data query indexes](docs/GAME_DATA_QUERY_INDEXES.md) | Declared scalar equality queries, bounded cursors, and PostgreSQL GIN strategy |
| [Game Data inventory and ownership](docs/GAME_DATA_INVENTORY_OWNERSHIP.md) | Stage 19.5 design for catalog definitions, stack balances, unique instances, and equipped state |
| [Game Data rewards](docs/GAME_DATA_REWARDS.md) | Trusted reward definitions, server-validated grants, idempotency, and atomic wallet integration |
| [Game Data progression](docs/GAME_DATA_PROGRESSION.md) | Immutable XP thresholds, idempotent trusted awards, aggregate progress, and level calculation |
| [Game Data achievements](docs/GAME_DATA_ACHIEVEMENTS.md) | Immutable achievement definitions, progression requirements, idempotent unlocks, and optional wallet rewards |
| [Game Data quests](docs/GAME_DATA_QUESTS.md) | Immutable multi-objective quests, server-validated progress events, idempotent completion, XP, and wallet rewards |
| [Game Data event settlement](docs/GAME_DATA_EVENT_SETTLEMENT.md) | Stage 19.13 immutable final rankings, rank-based reward tiers, and retry-safe reward distribution |\n| [Game Data seasons and events](docs/GAME_DATA_SEASONS_EVENTS.md) | Immutable seasonal windows, timed events, idempotent trusted score events, and bounded leaderboards |
| [Game Data wallet and ledger](docs/GAME_DATA_WALLET_LEDGER.md) | Integer currency units, player/system accounts, append-only double-entry movements, and trust boundaries |
| [Tenant database security](docs/tenant-security.md) | PostgreSQL RLS, tenant roles, and database isolation |
| [Trusted API boundary](docs/trusted-api-boundary.md) | Tenant-facing facades versus privileged in-process APIs |
| [Deployment and runtime configuration](docs/DEPLOYMENT_RUNTIME.md) | Runtime lifecycle, configuration, startup, readiness, and shutdown |
| [Observability](docs/OBSERVABILITY.md) | Metrics contracts, structured logging, dashboards, and alert guidance |
| [PostgreSQL backup, restore, and DR](docs/POSTGRES_BACKUP_RESTORE_DR.md) | Backup strategy, restore procedure, and recovery planning |
| [Performance and load testing](docs/PERFORMANCE_LOAD_TESTING.md) | Benchmark harness, workload design, and capacity-test methodology |
| [Release management](docs/RELEASE_MANAGEMENT.md) | Versioning, release checks, migration compatibility, and rollback |

## Project status and limitations

SocialCore is an evolving backend foundation. Its source code, migrations, tests, and operational documentation are available in this repository, but that does not mean a consuming application is automatically production-ready.

Before production use, the host team must validate its own authentication and authorization integration, provision database roles and RLS, configure secrets and backups, implement monitoring and alerting, perform restore and load-testing drills against representative infrastructure, and protect privileged operational routes.

The repository does not currently publish a public npm package or deploy a production host. Review the release and deployment documentation and validate the target environment before relying on it in production.

## License

The package is currently marked UNLICENSED in package.json. No open-source license is granted by this repository at this time. Contact the repository owner for licensing terms.
