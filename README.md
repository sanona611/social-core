# SocialCore

Game-agnostic, multi-application social platform core.

## Foundation

- App registry and app-local account identity contracts.
- Optional cross-app identity linking with paired, single-use ownership proofs.
- Explicit permission-scoped consent (default deny).
- Append-only audit service with per-app SHA-256 hash chaining.
- PostgreSQL persistence adapters for app registry, identity linking, consent, and audit.
- Provider-agnostic external credential verification with app-scoped issuer/audience and nonce validation.
- Session management with refresh-token rotation and reuse detection.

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

## External credential verification

Register a verifier for each allowed app/provider pair. The verifier adapter is a security boundary: it must validate the provider's cryptographic signature, permitted signing algorithm, trusted key source, and token format before returning claims. SocialCore independently checks the configured issuer, audience, one-time nonce, subject, issue time, and expiration.

```ts
import { CredentialVerificationService } from "@social-core/core";
import type { AppId } from "@social-core/core";

const credentials = new CredentialVerificationService([{
  // Registration shown below

  appId: "shelemkadeh" as AppId,
  provider: "google",
  issuer: "https://accounts.google.com",
  audiences: [process.env.GOOGLE_CLIENT_ID!],
  verifier: googleIdTokenVerifier,
}], nonceStore);

const identity = await credentials.verify({
  appId: "shelemkadeh" as AppId,
  provider: "google",
  token: providerIdToken,
  expectedNonce: authenticationAttemptNonce,
});
```

The example's `googleIdTokenVerifier` is an application-supplied adapter; it is not included or implicitly trusted by SocialCore. Generate a cryptographically random nonce for every authentication attempt and persist it server-side. The required nonce store must atomically consume the app+nonce pair exactly once; SocialCore fails closed if consumption fails or the nonce was already used. Never accept a provider subject, issuer, audience, or verified timestamp supplied directly by a client.

The resulting `VerifiedExternalIdentity` is a verified provider identity, not a SocialCore user ID. Resolve or provision an app-local account through a separate authenticated workflow. Never automatically merge accounts based on email or display name.

## Tenant database security

Per-application PostgreSQL row-level security and role provisioning are documented in [Tenant database security](docs/tenant-security.md). Apply migrations 002 and 003 after the initial schema. Provision a distinct restricted LOGIN role for each app. Keep the SocialCore service connection separate and trusted.

## Important boundaries

- Run migrations before using the persistence adapter.
- Authentication provider adapters must verify signatures and key trust; claim validation alone is not cryptographic verification.
- The adapter does not implement ownership-proof verification. Supply a production proof verifier separately.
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
