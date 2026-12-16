# SocialCore — Architecture Decision

- Status: Accepted for the extraction foundation
- Date: 2026-12-16
- Repository: `sanona611/social-core`

## Identity model: hybrid

1. App accounts own app-local profiles, friends, conversations, presence, moderation state, and game statistics.
2. Global identity is optional and links app accounts only after proof of control and explicit confirmation.
3. External identities are login credentials, never SocialCore user IDs.

## Tenant isolation and sharing

- Every app-owned record is scoped by `app_id`; database constraints and server authorization enforce boundaries.
- Cross-app access defaults to deny and requires explicit per-permission consent.
- Messages, conversations, reports/evidence, restrictions, and audit records are never cross-app shareable.
- Never auto-merge by email, username, display name, or provider profile fields.
- PostgreSQL RLS derives tenant identity from `session_user` and mapped runtime roles. A shared connection authenticated as one tenant role cannot represent multiple tenants merely by changing a request parameter. A privileged/trusted backend connection is a separate deployment model and must enforce app scoping in persistence; do not describe it as RLS-isolated. The host must choose and document one model and restrict credentials accordingly.

## Audit and security

- Security and administrative events are immutable, app-scoped records.
- Every event identifies actor, action, outcome, resource, and correlation ID.
- Audit metadata is allowlisted and must never contain credentials, tokens, request bodies, message contents, or moderation evidence.
- PostgreSQL persistence implements atomic per-app sequence allocation, canonical event hashing, event insertion, and chain-head updates.
- PostgreSQL chain verification checks sequence continuity, previous-hash links, event hashes, and the stored chain head. A valid chain proves internal consistency, not protection against privileged full rewrites.
- Hash chains are tamper-evident, not a substitute for protected backups, access controls, external checkpoints, or independent verification.
- Failed authorization attempts should be recorded with a stable reason code; do not log secrets while recording them.

## Runtime trust boundaries

- `SocialCoreClient` is the tenant-facing facade. Its supported operations accept a trusted host-selected app ID and bearer header, authorize a named permission, and derive actor/user IDs only from the verified request principal.
- `SocialCoreAdmin` is an operational facade. Never expose it through tenant-facing routes.
- The legacy `SocialCoreRuntime` service properties and raw persistence adapter remain trusted in-process APIs for migration and advanced integrations. They accept explicit IDs and do not independently prove those IDs came from an authenticated request. Do not pass client-controlled actor IDs to them.
- TypeScript types are not a security boundary. Only server code may construct the runtime, select tenant routing, hold database credentials, or call trusted/admin APIs.

## Deployment

Start as a modular TypeScript package in the consuming backend. PostgreSQL and other infrastructure belong behind ports. No microservices or network hop is required in the first phase.

## Extraction sequence

1. Domain contracts.
2. App registry, verified identity linking, and consent engine.
3. Audit & Security Core with immutable PostgreSQL adapter and chain verification.
4. PostgreSQL adapters, migrations, runtime tests, and tenant-isolation security tests.
5. Profiles, usernames, friendships, blocks, presence, messaging, moderation, and public SDK.

## Production gates

Do not enable cross-app identity linking or consent-based reads in production until proof verification, transactional PostgreSQL adapters, authorization checks, audit persistence, and security tests are implemented. Do not treat the tenant-facing facade as a replacement for deployment-level RLS and database-role review.
