# SocialCore V2 — Architecture & Technical Specification

**Status:** Proposed architecture  
**Target branch:** `v2-development`  
**Baseline:** Existing `main` branch  
**Primary stack:** TypeScript + PostgreSQL

## 1. Product vision

SocialCore is a reusable, embeddable social backend for games and applications. It provides independent social capabilities without forcing every host application to adopt a complete social network, authentication system, game-data model, or messaging stack.

Typical consumers include:
- A game that needs profiles, friendships, and optional presence.
- A messaging application that needs profiles, blocking, and private messaging, but no game-data features.
- An application that only needs user profiles and avatars.
- A multi-application platform that wants isolated social spaces per application.

The product must remain modular: a host enables only the capabilities it needs.

## 2. Architectural principles

1. **Small Core:** Core owns lifecycle, configuration, context, module registration, dependency validation, and shared contracts—not product features.
2. **Opt-in capabilities:** Every feature module is explicitly enabled.
3. **No accidental coupling:** Game Data must not be required by Profiles or Messaging. Friendship is required by Messaging only when friend-only delivery is configured.
4. **Host-owned identity:** Existing applications may authenticate users themselves and pass a verified identity to SocialCore.
5. **Secure isolation:** Every tenant-owned operation is scoped to an application context and authorized at the service boundary and persistence layer.
6. **Progressive complexity:** Simple Mode is the default. Advanced multi-tenant controls are optional.
7. **Adapter boundaries:** Database, cache, object storage, and authentication integrations are replaceable adapters.
8. **Data-safe lifecycle:** Disabling a module does not delete its data.
9. **TypeScript-first DX:** Public APIs, configuration, and module contracts are strongly typed.
10. **Explicit migrations:** Each module owns its schema migrations and migration lifecycle.

## 3. Layered architecture

### 3.1 Core

Core responsibilities:
- Initialize and dispose the SocialCore instance.
- Validate configuration and module dependencies.
- Provide application and actor context.
- Register modules and adapters.
- Expose stable shared contracts and error types.
- Coordinate module lifecycle and health checks.

Core must not contain profile, friendship, messaging, game, or provider-specific authentication business logic.

### 3.2 Modules

Modules implement user-facing social capabilities:
- Profiles
- Avatars
- Friendships
- Blocking
- Messaging
- Notifications
- Presence
- Moderation

Each module is independently enabled and owns its service API, persistence schema, migrations, validation, and tests.

### 3.3 Extensions

Extensions provide domain-specific capabilities that are not required by the social foundation:
- Game Data
- Achievements
- Leaderboards
- Game-specific progression

An extension may depend on Core contracts, but Core and general social modules must never depend on an extension.

### 3.4 Adapters

Adapters integrate infrastructure:
- PostgreSQL
- Redis
- Local file storage
- S3-compatible object storage
- OIDC authentication integration
- Optional queue/event transport

Adapters implement documented interfaces and must not leak vendor-specific types into public module APIs.

## 4. Module activation and dependency model

A host explicitly enables modules during initialization.

Example:

```ts
const social = await SocialCore.create({
  app: { id: "my-game" },
  database: postgresAdapter,
  modules: {
    profiles: true,
    avatars: { storage: s3Storage },
    friendships: true,
    blocking: true,
    messaging: { policy: "friends-only" },
  },
});
```

The example is illustrative; final names and signatures are to be established during implementation.

Rules:
- A disabled module exposes no operational service.
- Enabling a module validates all required dependencies at startup.
- `messaging: { policy: "friends-only" }` requires Friendships and Blocking enforcement.
- Messaging may support a future explicit open-messaging policy without requiring Friendships.
- Avatars may integrate with Profiles, but profile records should not own storage implementation details.
- Extensions are registered separately from core modules.
- Module deactivation preserves stored data unless a separate destructive maintenance operation is explicitly requested.

## 5. Application and identity model

### 5.1 App-scoped identity

The default identity boundary is an application. A user identifier is unique within the application scope unless a host explicitly supplies a stable identity mapping.

Conceptual key:

```text
(app_id, user_id)
```

Do not assume that the same person using two applications should automatically be linked across those applications.

### 5.2 Host-owned authentication

Authentication is not mandatory in Core. A host may:
- Authenticate users using its existing system.
- Validate its own session or access token.
- Pass a verified actor identity to SocialCore through a trusted server-side API.

SocialCore must never trust a client-supplied user ID without a trusted authentication boundary.

### 5.3 Optional auth adapters

Optional adapters may provide OIDC or other integrations. They must map provider identities to the host/application identity model without forcing all consumers to use the same provider.

Cross-application identity linking and consent are out of scope for the default V2 identity model. If introduced later, they require a separate explicit module, consent model, audit trail, and security review.

## 6. Profiles module

Responsibilities:
- Read and update public profile fields.
- Support configurable profile attributes where appropriate.
- Enforce application-scoped ownership and visibility rules.
- Expose typed service methods and stable error codes.

Profile data should be separate from authentication credentials and provider tokens.

Suggested conceptual fields:
- app_id
- user_id
- display_name
- bio
- avatar reference
- created_at
- updated_at

Do not store secrets or authentication tokens in profile records.

## 7. Avatars and storage

Avatar upload is a dedicated capability, not merely a writable URL field.

The upload pipeline must:
1. Authenticate and authorize the actor.
2. Enforce file-size and allowed-format limits.
3. Verify actual file content rather than trusting the supplied MIME type.
4. Decode and safely re-encode supported images.
5. Apply image dimension and resource limits.
6. Generate normalized variants/thumbnails where configured.
7. Store through a Storage Adapter.
8. Persist an opaque storage key or asset reference, not an arbitrary untrusted URL.
9. Replace the profile reference transactionally where possible.
10. Clean up obsolete objects asynchronously and safely.

Storage adapters:
- `storage-local` for development.
- `storage-s3` for S3-compatible production storage.

The public API must not expose filesystem paths or storage credentials.

## 8. Friendships module

Responsibilities:
- Send, accept, reject, and cancel friend requests.
- List friends with pagination.
- Remove an existing friendship.
- Enforce uniqueness and valid state transitions.
- Prevent self-friendship.
- Define deterministic behavior for duplicate or concurrent requests.

Friendship state transitions must be transactional. The module should expose domain-level operations rather than requiring consumers to manipulate database rows.

## 9. Blocking module

Responsibilities:
- Block and unblock users.
- List blocked users.
- Enforce block policies across relevant modules.

Blocking must be checked by Friendship and Messaging operations. A blocked relationship must not be bypassed by calling a lower-level messaging endpoint directly.

The exact directional policy (whether one-sided blocking prevents all contact or only contact initiated by the blocker) must be documented and tested consistently.

## 10. Messaging module

Responsibilities:
- Create conversations and send private messages.
- List conversations and messages with cursor pagination.
- Track delivery/read state where enabled.
- Support idempotent message creation.
- Enforce participant membership and block policies.
- Apply configurable rate and payload limits.

Policies:
- **Friends-only:** sender and recipient must be accepted friends; Blocking must be enabled and enforced.
- **Open:** only available when explicitly configured; Blocking remains enforced.

Messaging must not depend on Game Data, Achievements, or Leaderboards.

Message writes and related conversation updates must be transactional. Idempotency keys should prevent duplicate message creation on retries.

## 11. Notifications module

Notifications are optional and should be driven by domain events or explicit module calls.

Potential channels:
- In-app notification records.
- Push/email delivery through optional providers.
- Queue-backed asynchronous delivery.

A provider outage must not corrupt the originating friendship or messaging transaction. Use an outbox or equivalent reliable delivery pattern when asynchronous delivery is enabled.

## 12. Presence module

Presence is optional and may use Redis or another ephemeral store.

Responsibilities:
- Online/offline or last-seen state.
- Optional heartbeat and expiry.
- Application-scoped presence.
- Privacy controls where required.

Presence is ephemeral and must not be a hard dependency for Profiles, Friendships, or Messaging.

## 13. Game Data extension

Game Data is an independent extension, not a Core module.

It may store namespaced game state such as:
- Currency balances.
- Level or progression.
- Premium entitlement flags.
- Game-specific counters.
- Versioned JSON state.

Requirements:
- Namespace data by application and game/domain.
- Validate writes and enforce authorization.
- Support atomic updates for balances and counters.
- Prevent arbitrary client-side mutation of privileged values.
- Provide auditability for sensitive economy operations.
- Define concurrency and idempotency semantics.

No social module may require Game Data to be enabled.

## 14. Persistence and tenancy

### 14.1 PostgreSQL baseline

PostgreSQL is the primary persistence target. Each module owns its tables and migrations. Shared conventions include:
- Explicit `app_id` scoping.
- Appropriate composite indexes and uniqueness constraints.
- Foreign keys where ownership boundaries permit.
- UTC timestamps.
- Transaction boundaries documented per operation.
- Cursor-based pagination for growing collections.

### 14.2 Simple Mode

Simple Mode is the default setup:
- One application/database configuration.
- Application scope enforced in service queries and repository contracts.
- Minimal setup and no mandatory separate control-plane database.

### 14.3 Advanced Mode

Advanced Mode may add:
- PostgreSQL Row-Level Security.
- Separate trusted control-plane connection.
- Stronger operational separation for multi-tenant hosting.
- Explicit tenant provisioning and management.

RLS is defense in depth, not a substitute for application authorization. Connection and transaction context must be set safely and reset reliably when pooled connections are reused.

If a separate control-plane pool is configured, its role and trust boundary must be explicit. It must not silently default to an untrusted tenant-facing connection while documentation claims isolation.

## 15. Module contract

Each module should follow a consistent contract, conceptually:

```ts
interface SocialModule<TServices> {
  name: string;
  dependencies?: string[];
  register(context: ModuleContext): Promise<TServices>;
  migrate?(context: MigrationContext): Promise<void>;
  healthCheck?(): Promise<HealthStatus>;
  dispose?(): Promise<void>;
}
```

The final contract must define:
- Dependency resolution and cycle detection.
- Initialization order.
- Failure rollback behavior.
- Migration ownership.
- Resource cleanup.
- Public service typing.
- Compatibility/version policy.

A module must not reach into another module's private repository or database tables. Cross-module behavior must use public contracts or domain events.

## 16. Public API and developer experience

Target DX:
- A minimal installation should take a few lines.
- Consumers should enable only required modules.
- TypeScript should infer which services are available from enabled modules where practical.
- Errors should have stable codes and predictable shapes.
- APIs should provide pagination and idempotency where appropriate.
- Configuration should have safe defaults and validate early.
- Examples should cover a game, a messaging application, and a minimal profile-only app.

Avoid requiring every consumer to understand control-plane databases, tenant provisioning, or internal role mapping for a basic single-application deployment.

## 17. Security requirements

- Never trust client-supplied identity without host verification.
- Enforce app scope on every tenant-owned read and write.
- Authorize every resource operation at the service boundary.
- Enforce blocking in all relevant communication paths.
- Validate and normalize all user-controlled input.
- Rate-limit sensitive and abuse-prone operations.
- Use parameterized SQL and safe transaction handling.
- Protect uploads against MIME spoofing, oversized files, malformed images, and path traversal.
- Keep secrets out of logs and profile data.
- Use least-privilege database roles.
- Test tenant isolation and cross-user authorization explicitly.
- Ensure pooled connection context cannot leak between tenants.
- Provide audit events for security-sensitive administrative actions.

## 18. Proposed repository structure

```text
social-core/
  packages/
    core/
    modules/
      profiles/
      avatars/
      friendships/
      blocking/
      messaging/
      notifications/
      presence/
      moderation/
    extensions/
      game-data/
      achievements/
      leaderboards/
    adapters/
      postgres/
      redis/
      storage-s3/
      storage-local/
      auth-oidc/
  examples/
    minimal/
    game/
    messaging-app/
  docs/
    architecture/
    guides/
    security/
  tests/
    integration/
    security/
```

This is a target structure, not a requirement to move every directory in one commit. A monorepo may be adopted incrementally while preserving the existing repository history.

## 19. Migration strategy from the current implementation

1. Preserve the current `main` branch as the stable baseline.
2. Develop V2 on `v2-development`.
3. Record and maintain this architecture document.
4. Introduce the new Core lifecycle and module registry before migrating feature code.
5. Define app/actor context and trusted host identity integration.
6. Implement PostgreSQL adapter contracts and migration conventions.
7. Rebuild or adapt Profiles, Friendships, Blocking, and Messaging as independent modules.
8. Add avatar storage pipeline as a dedicated capability.
9. Keep Game Data outside the social core as an extension.
10. Port only code that passes the new module contracts and security tests.
11. Provide migration tooling or documented migration paths for existing users.
12. Merge to `main` only after acceptance criteria are met.

Avoid a big-bang rewrite. Keep changes incremental and validate each module independently.

## 20. Acceptance criteria for V2

V2 is ready for release when:
- A minimal app can initialize Core and enable only Profiles.
- A messaging app can enable Profiles, Blocking, and Messaging without Game Data.
- A game can enable Game Data without enabling Messaging or Friendships.
- A host can provide verified identity without adopting SocialCore Auth.
- Friend-only Messaging refuses messages from non-friends.
- Blocking is enforced across friendship and messaging flows.
- Tenant isolation tests prove that one app cannot access another app's records.
- Avatar uploads enforce content, size, and image-processing constraints.
- Module migrations can run independently and safely.
- Disabling a module does not delete its data.
- Integration and security tests cover concurrency, authorization, idempotency, and tenant boundaries.
- Quickstart documentation supports a working minimal setup without advanced infrastructure.

## 21. Decisions and open design questions

### Decisions for V2
- Core remains small and feature-agnostic.
- Modules and extensions are opt-in.
- Host-owned authentication is supported as a first-class path.
- App-scoped identity is the default.
- PostgreSQL is the primary database.
- Simple Mode is the default developer experience.
- Game Data is an independent extension.
- Messaging friend-only policy requires Friendships and Blocking.
- Storage is abstracted behind adapters.

### To settle during implementation
- Final package manager and monorepo tooling.
- Exact public API and module typing strategy.
- Whether Messaging supports group conversations in the first V2 release.
- Exact block-direction semantics.
- Event/outbox implementation and queue adapter.
- Avatar variants, limits, and supported formats.
- Whether Redis is required for any production feature or remains fully optional.
- Versioning and backward-compatibility policy for module contracts.

---

**Implementation rule:** When a feature conflicts with modularity, tenant isolation, or host-owned identity, preserve those architectural boundaries rather than adding hidden coupling.
