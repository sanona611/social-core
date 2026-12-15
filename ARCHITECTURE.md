# SocialCore — Architecture Decision

- Status: Accepted for the extraction foundation
- Date: 2026-12-15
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

## Audit and security

- Security and administrative events are immutable, app-scoped records.
- Every event identifies actor, action, outcome, resource, and correlation ID.
- Audit metadata is allowlisted and must never contain credentials, tokens, request bodies, message contents, or moderation evidence.
- The production adapter must use append-only database permissions and a per-app hash chain. Sequence allocation, canonical event hashing, insert, and chain-head update must be atomic and concurrency-safe.
- Hash chains are tamper-evident, not a substitute for protected backups, access controls, external checkpoints, or independent verification.
- Failed authorization attempts should be recorded with a stable reason code; do not log secrets while recording them.

## Deployment

Start as a modular TypeScript package in the consuming backend. PostgreSQL and other infrastructure belong behind ports. No microservices or network hop is required in the first phase.

## Extraction sequence

1. Domain contracts.
2. App registry, verified identity linking, and consent engine.
3. Audit & Security Core (domain service implemented; immutable PostgreSQL adapter and verification tooling pending).
4. PostgreSQL adapters, migrations, runtime tests, and tenant-isolation security tests.
5. Profiles, usernames, friendships, blocks, presence, messaging, moderation, and public SDK.

## Production gates

Do not enable cross-app identity linking or consent-based reads in production until proof verification, transactional PostgreSQL adapters, authorization checks, audit persistence, and security tests are implemented.
