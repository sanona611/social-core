# SocialCore Architecture

- Status: Accepted
- Date: 2026-12-18
- Product: SocialCore reusable social infrastructure

## Product boundary

SocialCore is a game-agnostic, application-agnostic social core. It is not a standalone social network, messaging product, identity provider, or user directory.

Each consuming game or application owns an independent social environment:

- Its own accounts and authentication lifecycle.
- Its own profiles, friendships, blocks, conversations, messages, groups, presence, notifications, and moderation state.
- Its own roles, permissions, and application configuration.
- Its own retention and deletion lifecycle.

SocialCore shares implementation and infrastructure primitives, never user identity or social data by default.

## Explicit non-goals

The core must not provide these as built-in capabilities:

- Global users or global identities.
- Cross-application account linking or account merging.
- Shared login or single sign-on between consuming applications.
- Cross-application friend lists, conversations, messages, groups, profiles, or content.
- Cross-application consent-based data sharing.

Any future cross-application integration would require a separately approved extension, explicit opt-in, authorization, isolation, and audit design. It is not part of the current product scope.

## Application isolation

- Every tenant-owned row is scoped to one application.
- Every request resolves its application from trusted server-side routing/configuration, never from an untrusted request body.
- Runtime database access must be restricted to the selected application.
- PostgreSQL RLS must be enabled and forced where applicable; runtime roles must not own protected tables and must not have BYPASSRLS.
- Migration/owner credentials and runtime credentials are separate.
- A shared runtime instance may serve multiple applications only when the database adapter can prove isolation for every operation. Otherwise use a separately authenticated runtime pool per application.
- No privileged fallback, caller-controlled GUC, or role-switching trick may be used to simulate tenant identity.

## Core modules

The supported social primitives are:

1. Authentication and app-local accounts.
2. App-local profiles.
3. Friendships and blocks.
4. Direct messaging and conversation primitives.
5. Presence.
6. Notifications and delivery outbox.
7. Moderation, reports, and moderation evidence.
8. Authorization and roles.
9. Audit, rate limiting, health, and maintenance.

A module belongs in the core only when it directly supports independent social services for a consuming application.

## Security invariants

- Secure defaults; disabling protections requires explicit configuration.
- Authorization derives actor and tenant identifiers from a verified request context.
- Mutations and their audit records are atomic.
- Sensitive administrative reads are audited before data access.
- Audit metadata never contains credentials, tokens, private message bodies, or moderation evidence.
- Private message content is available to authorized administrators through audited moderation/administrative workflows.
- Tenant isolation is verified using real restricted runtime database roles, not only superuser-based integration tests.
- Multi-step operations that must succeed together run in one transaction.
- Maintenance and retention claims in documentation must correspond to executable code and tests.

## Data lifecycle

Every table must have a documented owner, retention purpose, and deletion mechanism. Account deletion must account for sessions, refresh tokens, messages, moderation evidence, audit obligations, and foreign-key behavior. Retention migrations must not be changed without an approved policy and an upgrade-safe migration plan.

## Runtime and packaging

- Modular monolith; no microservices or network hop by default.
- PostgreSQL and external providers remain behind adapters/ports.
- The core must not depend on a specific game, chat platform, or client UI.
- Platform-specific verification belongs in provider adapters, not in social domain services.
- Migration paths are resolved relative to the installed package, not the caller's working directory.
- Builds use a committed lockfile and reproducible CI installation.

## Transition status

The repository is being aligned with this decision. The following legacy areas are known to remain in the current implementation and must be removed or reduced in compatibility-reviewed steps:

- Global identity model, account-linking service, and cross-app consent service.
- Global registry/capability access paths that require a privileged control-plane connection.
- Database schema objects that exist only to support cross-app identity/consent.
- Documentation and tests that describe or assume shared identity and cross-app data sharing.

Do not claim these legacy capabilities have been removed until their runtime wiring, public exports, persistence queries, tests, and schema lifecycle have all been addressed. Existing numbered migrations are immutable; schema cleanup must use new forward-only migrations and preserve upgrade safety.

## Change acceptance

Before adding or retaining a feature, ask: does it directly enable an application to provide its own independent social features? If not, it does not belong in the core.

A security or architecture statement is accepted only when implementation and automated tests enforce it.
