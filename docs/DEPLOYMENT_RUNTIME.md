# Deployment and runtime configuration

This guide defines the deployment contract for applications that embed SocialCore. SocialCore is a backend library, not a standalone HTTP server. The consuming application owns the HTTP listener, routes, process lifecycle, TLS termination, secrets, and deployment image. Building this repository does not produce a runnable SocialCore web service.

## Deployment boundary

The production topology has three separately managed components:

1. **Host application** — the API/worker process that imports SocialCore, validates HTTP requests, maps trusted hostnames/routes to app IDs, and exposes only approved client-facing operations.
2. **PostgreSQL** — the durable system of record. The host supplies private service and, where configured, a separate control-plane connection.
3. **External providers** — identity, notification, object storage, and other integrations. Provider credentials and adapters remain server-side.

Do not expose SocialCore runtime objects, raw persistence, the PostgreSQL pool, admin APIs, outbox operations, or migration credentials to browsers, Telegram WebApps, or untrusted plugins. The HTTP boundary must derive the app ID and actor identity from trusted server routing and verified credentials.

## Runtime requirements

- Node.js 20 or newer. Pin a supported Node.js major version in the host application's runtime and CI.
- PostgreSQL 14 or newer; use the same major version in staging and production where practical.
- Install a pinned SocialCore Git commit or a reviewed immutable package version. Avoid deploying from a moving branch name such as main.
- Build the consuming application in CI and deploy the exact tested artifact. Do not run TypeScript compilation or dependency installation as part of container startup.
- Use a non-root container user, a read-only root filesystem where practical, and a writable temporary directory only when required.
- Keep production, staging, local development, and benchmark databases separate.

## Required configuration

The host application should validate required configuration before accepting traffic and fail startup on missing or malformed values.

| Setting | Purpose | Handling |
| --- | --- | --- |
| `SOCIAL_CORE_DATABASE_URL` | Runtime service connection used by the quickstart factory | Secret; backend only |
| `SOCIAL_CORE_CONTROL_DATABASE_URL` | Optional separate trusted connection for app registry and capability control-plane data | Secret; backend only |
| `SOCIAL_CORE_MIGRATION_URL` | Migration runner connection | Secret; deploy job only; never injected into the long-running app |
| `TELEGRAM_BOT_TOKEN` | Telegram Mini App verification and bot integration | Secret; backend only |
| `GOOGLE_CLIENT_ID` | Google OIDC audience configuration | Configuration value; backend |
| `NODE_ENV` | Host application environment | Non-secret; use production in production |

These names are deployment conventions. The SocialCore library does not automatically read environment variables; the host passes validated values to its runtime factory. The migration script reads `DATABASE_URL`, so a deployment job can map its secret to that variable for the duration of the migration command.

Never commit a populated `.env` file, print environment variables in CI, or include credentials in exception messages. The repository's `.gitignore` excludes `.env` and `.env.*` while allowing `.env.example`.

## Database role separation

Use separate PostgreSQL identities for distinct responsibilities:

- **Migration role:** owns/changes schema and runs numbered migrations during a controlled deployment job. It is not available to the application process.
- **Runtime service role:** performs the trusted SocialCore persistence operations. It is not a superuser. Because current persistence paths include tables without tenant RLS, this role is privileged and must remain inside trusted backend code.
- **Control-plane role (optional):** a separate trusted connection for global app registry and capability persistence. The runtime supports `controlPlaneConnectionString`; when omitted, it reuses the service pool. Use a distinct least-privilege role only after verifying its exact grants against the required control-plane operations.
- **Tenant SQL roles:** distinct per-app logins for the narrowly supported RLS-protected direct-SQL topology. Do not use a tenant role as the runtime service connection.

Do not grant the runtime role schema ownership, superuser, or `BYPASSRLS` by default. If a reviewed deployment design requires bypassing RLS for trusted service queries, treat that role as a highly privileged credential and document the compensating application controls. See [PostgreSQL deployment model](./postgres-deployment.md) and [tenant security](./tenant-security.md).

## Build and release flow

Use a CI-built immutable artifact and a separate, serialized migration job.

1. CI checks out an exact commit, installs dependencies using the repository lockfile with `npm ci`, runs dependency audit, typecheck, unit/runtime tests, PostgreSQL integration tests, and build.
2. CI produces the host application's deployment artifact and records the source commit and artifact digest.
3. A protected deployment job provisions/validates database roles and applies migrations using only the migration credential:
   
       DATABASE_URL="$SOCIAL_CORE_MIGRATION_URL" npm run db:migrate
       DATABASE_URL="$SOCIAL_CORE_MIGRATION_URL" npm run db:migrate:status

4. The deployment job verifies migration status and records the applied version/checksum. Do not run migrations independently from every application replica.
5. Deploy the immutable host artifact to staging, run readiness and application smoke tests, then promote the same artifact to production after approval.
6. Keep rollback code compatible with the database schema. Database migrations are not automatically reversed by rolling back an application artifact.

The repository CI uses the committed root and Telegram example lockfiles with `npm ci --no-audit --no-fund`; it also runs `npm audit --audit-level=high`. Host-application release pipelines should use the host's committed lockfile and `npm ci` where supported. Do not assume the library repository's CI artifact is itself a deployable service.

## Runtime construction

The quickstart factory creates and owns its internal pool. A minimal host integration follows this pattern:

    import {
      createSocialCoreFromConnectionString,
    } from "@social-core/core";

    const social = createSocialCoreFromConnectionString({
      connectionString: process.env.SOCIAL_CORE_DATABASE_URL,
      controlPlaneConnectionString:
        process.env.SOCIAL_CORE_CONTROL_DATABASE_URL || undefined,
      pool: {
        max: 20,
        connectionTimeoutMillis: 3000,
        idleTimeoutMillis: 30000,
        application_name: "social-core-api",
        ssl: { rejectUnauthorized: true },
      },
      healthCheckTimeoutMs: 3000,
      defaultUserRoleId: "user",
    });

The example pool size is illustrative, not a production recommendation. Set it from measured query mix, replica count, database connection budget, and background worker load. Ensure TLS options match the actual certificate deployment; do not disable certificate verification to work around a misconfigured database.

If the host constructs and supplies its own `pg.Pool` through `createSocialCore({ pool })`, the host retains pool ownership unless it explicitly sets `ownsPool: true`. Close externally owned pools after SocialCore has drained its work.

When using a separate control-plane pool, account for its connections in the total deployment connection budget. The runtime closes it only when created/owned by the runtime or when ownership is explicitly transferred.

## Startup sequence

The host process should use a deterministic startup sequence:

1. Validate configuration and load secrets from the deployment secret manager.
2. Create the runtime and pools.
3. Check database readiness using `await social.health.check()`; fail startup or remain out of service if the result is not `ready`.
4. Verify migration status through the deployment process, not by running migrations from the API process.
5. Bootstrap app registry, base roles, permissions, and capabilities idempotently using trusted administrative code. Do not expose bootstrap operations as public routes.
6. Register provider verifiers and notification delivery handlers before starting dependent workers.
7. Start the host HTTP listener and only then mark the instance ready for traffic.

The runtime constructor wires services but does not automatically register product-specific apps, roles, permissions, or capabilities. The host owns that bootstrap policy.

## Health and readiness

`social.health.check()` performs a bounded PostgreSQL readiness probe and returns:

- `ready` with database `up` when the database probe succeeds.
- `not_ready` with database `down` when the probe fails.
- `not_ready` with database `unknown` when the runtime is closed or cannot begin a tracked operation.

Expose a host-owned readiness endpoint that maps `ready` to HTTP 200 and `not_ready` to HTTP 503. Do not expose database details, connection strings, SQL errors, or credentials in the response.

A liveness endpoint should report whether the host process/event loop is alive; it should not fail solely because PostgreSQL is temporarily unavailable. Keep liveness and readiness separate so an orchestrator does not create restart loops during a database outage.

## Graceful shutdown

On SIGTERM/SIGINT, the host should:

1. Mark the instance unready and stop accepting new HTTP requests.
2. Stop scheduling background work and stop accepting new jobs.
3. Allow in-flight HTTP handlers to finish within the host's termination grace period.
4. Call `await social.close()`. This stops the managed notification outbox worker and drains tracked SocialCore operations. Pools created and owned by the runtime are closed by it.
5. Close any externally owned pools and other host resources.
6. Exit before the orchestrator's hard termination deadline.

The host must make shutdown idempotent and enforce a bounded overall deadline. Do not call `process.exit()` before cleanup completes. If the host owns a pool passed to SocialCore, call `social.close()` before `pool.end()`.

## Background workers and replicas

- Run one or a deliberately bounded number of maintenance schedulers; do not run an uncoordinated cleanup batch from every API replica.
- The outbox worker uses database-backed leases/claims, but external delivery handlers must still be idempotent because delivery is at-least-once.
- Configure worker concurrency and pool budgets independently from HTTP request concurrency.
- Monitor outbox lag, retries, dead-letter volume, lease expiry, pool waiting, query latency, and database connection saturation.
- Ensure all replicas use the same schema version and compatible application artifact during rolling deployments.

## Container guidance for the consuming host

The Dockerfile belongs in the consuming backend repository because SocialCore does not define an HTTP entry point or a server start command. A production image should:

- Use a pinned Node.js LTS base image and deterministic dependency installation.
- Build in a multi-stage pipeline; copy only compiled application output and production dependencies into the final image.
- Run as a non-root user with a minimal filesystem and no compiler/toolchain in the runtime layer.
- Receive database/provider secrets at runtime from the orchestrator's secret manager.
- Define a host-owned healthcheck endpoint and stop timeout aligned with graceful shutdown.
- Avoid baking environment-specific configuration, credentials, migration tools, or database dumps into the image.

Do not publish a Docker image for this library as though it were a standalone API service.

## Deployment acceptance checklist

- [ ] The consuming host application has an explicit, reviewed HTTP/API entry point.
- [ ] Runtime and migration credentials are separate; secrets are injected at runtime.
- [ ] The exact source commit and artifact digest are recorded.
- [ ] Migrations run once in a protected deployment job and status is verified.
- [ ] App, role, permission, and capability bootstrap is idempotent and server-only.
- [ ] Database TLS certificate verification is enabled for remote connections.
- [ ] Pool sizing is calculated across all replicas and workers.
- [ ] Readiness and liveness are separate and do not leak internal details.
- [ ] SIGTERM/SIGINT shutdown drains requests, workers, and owned pools.
- [ ] Outbox delivery handlers are idempotent and monitored.
- [ ] Staging smoke tests pass before production promotion.
- [ ] Rollback compatibility with the deployed schema has been reviewed.

A deployment is not production-ready merely because the library builds or the database accepts a connection. The consuming host, its security boundary, migration process, operational controls, and recovery procedures must be validated together.
