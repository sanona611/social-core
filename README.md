# SocialCore

Game-agnostic social infrastructure for games and applications. Each consuming application owns its own accounts and all user/social data. SocialCore reuses code and infrastructure; it does not create shared identities, friendships, conversations, content, or login sessions across applications.

> **Architecture transition:** the current codebase still contains legacy cross-application identity-linking and consent modules. They are not part of the target product model and are scheduled for removal through compatibility-reviewed code and schema changes. Until that removal is complete, do not enable or expose those legacy APIs in production.

## Foundation

- App registry and app-local account identity contracts.
- App-local accounts and provider identities; provider credentials resolve only to accounts inside the selected app.
- Append-only audit service with per-app SHA-256 hash chaining.
- PostgreSQL persistence adapters for app registry, identity linking, consent, and audit.
- Provider-agnostic external credential verification with app-scoped issuer/audience and nonce validation.
- Native Google OpenID Connect ID-token verifier using RS256 and Google's rotating JWKS.
- Telegram Mini App initData verifier with HMAC-SHA-256 validation, freshness checks, and atomic replay prevention.
- Session management with refresh-token rotation and reuse detection.
- App-scoped external identity registry for linking verified provider subjects to local accounts.
- App-scoped role-based authorization with explicit permissions and default-deny evaluation.
- Private direct messaging restricted to accepted friends, with per-user history clearing and idempotent sends.
- App-scoped notification inbox and preferences, transactional message notification outbox, and per-conversation read receipts.
- App-scoped reporting, moderation review, immutable message evidence, reversible enforcement actions, and user appeals.
- App-scoped presence leases with multi-session online state, friend-aware visibility, and configurable last-seen privacy.
- Per-app capability registry with dependency validation and runtime enforcement for presence and last-seen.

## Migration runner

Use `npm run db:migrate` to apply numbered SQL migrations in order. The runner records each applied version, filename, SHA-256 checksum, and timestamp in `social_schema_migrations`, serializes concurrent runners with a PostgreSQL advisory lock, and applies each migration plus its history row in one transaction. `npm run db:migrate:status` reports pending migrations and fails on checksum drift or unknown database versions.

For a new empty database, run the migration command directly. Existing installations whose migrations were applied manually must be inspected and then explicitly baselined once, for example:

```bash
npm run db:migrate:baseline -- --baseline=20
```

Baseline mode only records the historical migration checksums; it does not execute or prove that every migration was applied. It checks a small set of required schema marker tables, so an operator must independently verify the full schema and choose the correct version before using it. Never baseline an incomplete database. After baselining, run `npm run db:migrate:status` and keep applied migration files immutable; make schema changes in new numbered files.

## نصب مستقیم از Git

این مخزن فعلاً در npm منتشر نشده و به‌صورت خصوصی/مستقیم از Git قابل نصب است. Node.js 20+ و دسترسی SSH به GitHub لازم است:

```bash
npm install git+ssh://git@github.com/sanona611/social-core.git#main
```

اسکریپت `prepare` هنگام نصب کتابخانه را build می‌کند. فایل‌های migration و `scripts/migrate.mjs` نیز در بسته قرار دارند. برای استفاده در محیط پایدار، پس از تثبیت نسخه یک commit مشخص را به‌جای `main` pin کنید.

## PostgreSQL setup

Requires PostgreSQL 14+ and Node.js 20+.

Apply the complete schema with the migration runner using a dedicated migration connection:

```bash
DATABASE_URL="$MIGRATION_DATABASE_URL" npm run db:migrate
DATABASE_URL="$MIGRATION_DATABASE_URL" npm run db:migrate:status
```

Do not apply individual migration files manually on a fresh database. Existing manually migrated databases must be reviewed and baselined as described in the [migration runner section](#migration-runner).

Create a `pg.Pool` in the consuming backend and pass it to `PostgresPersistence`:

```ts
import { Pool } from "pg";
import { PostgresPersistence } from "@social-core/core/postgres";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const persistence = new PostgresPersistence(pool);
```

## Session refresh

Refresh tokens are opaque, single-use credentials. Resolve the app from trusted server routing, then call the runtime helper; do not accept an app ID from the request body. The helper binds rotation to that app and participates in graceful shutdown.

```ts
const tokens = await socialCore.rotateRefreshToken({
  appId: appIdFromTrustedHostMapping,
  refreshToken: request.body.refreshToken,
});

response.json({
  accessToken: tokens.accessToken,
  refreshToken: tokens.refreshToken,
  accessExpiresAt: tokens.accessExpiresAt,
  refreshExpiresAt: tokens.refreshExpiresAt,
});
```

Return only the newly issued token pair. Treat refresh-token reuse as a compromised session family: revoke the family and require the user to authenticate again. Never log either token.

## Authenticated request context

Use `runtime.authenticateRequest({ appId, accessToken })` at the backend HTTP boundary. The host must resolve `appId` from trusted routing or server configuration (for example, a server-owned hostname-to-app mapping); do not accept it as authoritative from a request body, query parameter, or unverified header. Pass the raw bearer token after validating the expected Authorization scheme.

On success, SocialCore returns an immutable context with `principal.appId`, `principal.appUserId`, and `principal.sessionId`. Use these values as the actor and tenant scope for domain service calls; never forward client-supplied actor IDs. A missing, expired, revoked, cross-app, suspended-app, or identity-disabled session is rejected (returns `null` for invalid credentials; app/capability policy errors remain explicit). This context is an in-process server object, not a serializable client credential. Keep it within the request lifecycle.

```ts
const context = await socialCore.authenticateRequest({
  appId: appIdFromTrustedHostMapping,
  accessToken: bearerToken,
});
if (!context) throw new UnauthorizedError();

const { appId, appUserId, sessionId } = context.principal;
await socialCore.messaging.listConversations({ appId, appUserId });
// For presence, derive sessionId from this same principal.
```

## External credential verification

### Google OpenID Connect

SocialCore includes a Google ID-token adapter. It verifies the JWT signature locally against Google's remote JWKS, pins the accepted signing algorithm to RS256, validates Google's issuer, checks the configured OAuth client audience, and requires the standard identity/time/nonce claims. JWKS rotation and HTTP cache behavior are handled by the JOSE remote-JWKS implementation.

Install dependencies and configure the same client ID in both the adapter and the app-scoped registration:

```ts
import {
  CredentialVerificationService,
  GoogleIdTokenVerifier,
} from "@social-core/core";
import type { AppId } from "@social-core/core";

const googleClientId = process.env.GOOGLE_CLIENT_ID!;
const googleVerifier = new GoogleIdTokenVerifier({
  audiences: [googleClientId],
});

const credentials = new CredentialVerificationService([{
  appId: "shelemkadeh" as AppId,
  provider: "google",
  issuer: "https://accounts.google.com",
  audiences: [googleClientId],
  verifier: googleVerifier,
}], nonceStore);

const identity = await credentials.verify({
  appId: "shelemkadeh" as AppId,
  provider: "google",
  token: googleIdToken,
  expectedNonce: authenticationAttemptNonce,
});
```

Generate a cryptographically random nonce for every authentication attempt and persist it server-side. The required nonce store must atomically consume the app+nonce pair exactly once; SocialCore fails closed if consumption fails or the nonce was already used. Never accept a provider subject, issuer, audience, or verified timestamp supplied directly by a client.

The Google adapter accepts Google's documented issuer identifiers `https://accounts.google.com` and `accounts.google.com`. Configure the matching issuer string in the registration. Use Google's stable `sub` claim as the provider identity; email and display name are not account identifiers. The adapter does not fetch or trust user profile data.

### Telegram Mini App

SocialCore includes a server-side Telegram Mini App initData verifier. Pass the original raw `Telegram.WebApp.initData` string; never trust `initDataUnsafe`. The verifier derives the WebAppData secret from the bot token, validates the HMAC-SHA-256 hash with a timing-safe comparison, rejects duplicate parameters, validates the user ID, and enforces a configurable `auth_date` age and future-clock tolerance. Keep the bot token on the server.

```ts
import { TelegramMiniAppVerifier } from "@social-core/core";

const telegramVerifier = new TelegramMiniAppVerifier({
  botToken: process.env.TELEGRAM_BOT_TOKEN!,
  maxAuthAgeSeconds: 300,
});
const verified = await telegramVerifier.verifyOnce(rawTelegramInitData, persistence);
// verified.subject is Telegram user.id, not a SocialCore user ID.
```

Telegram initData has no OIDC nonce claim. This adapter intentionally remains separate from the OIDC credential-verification flow; a server nonce is not cryptographically bound to Telegram data. For production login, use `verifyOnce` with a shared atomic `TelegramInitDataReplayStore` (the `PostgresPersistence` adapter implements this port after migration 004). It stores only a SHA-256 digest of Telegram’s signed hash, rejects repeated/concurrent use, and prunes expired records during consumption. The synchronous `verify` method checks authenticity and freshness only; it does not prevent replay.

### Custom provider adapters

Register a verifier for each allowed app/provider pair. A custom verifier is a security boundary: it must validate the provider's cryptographic signature, permitted signing algorithm, trusted key source, and token format before returning claims. SocialCore independently checks the configured issuer, audience, one-time nonce, subject, issue time, and expiration.

The resulting `VerifiedExternalIdentity` is a verified provider identity, not a SocialCore user ID. Resolve or provision an app-local account through a separate authenticated workflow. Never automatically merge accounts based on email or display name.

## External identity registry

After verifying a provider credential on the server, attach its `VerifiedExternalIdentity` to an existing app-local account using `ExternalIdentityRegistryService`. The unique key is `(app_id, provider, issuer, subject)`: one account can have multiple providers, while one provider identity cannot belong to two accounts in the same app. The same provider identity can exist independently in another app. Account resolution is app-scoped. Tenant database roles receive read-only visibility through RLS; attach and detach operations must run through the trusted SocialCore service connection. No account merging or email/display-name matching occurs. Apply migration 005 before using this adapter.

## Tenant database security

Per-application PostgreSQL row-level security and role provisioning are documented in [Tenant database security](docs/tenant-security.md). Apply the numbered migrations using `npm run db:migrate` before starting the runtime. Provision a distinct restricted LOGIN role for each app. Keep the SocialCore service connection separate and trusted.

## Private messaging

Direct conversations are app-scoped and can be opened or used only while both accounts have an accepted friendship and neither account has blocked the other. The PostgreSQL adapter serializes message sends against friendship removal and blocking using the same per-account-pair transaction lock as the friendship subsystem.

MessagingService exposes conversation creation/listing, message sending, cursor-based history pagination, and per-user history clearing. Every send requires a caller-generated idempotency key (clientMessageId); replays with the same key and payload return the original message, while key reuse with a different payload is rejected. Message bodies are limited to 10,000 characters by default.

Clearing history advances only that member's cleared_through_sequence watermark. It does not delete message rows or alter the other participant's history. A later message appears normally for the member who cleared their history. Message history is ordered by a database-generated monotonic sequence and paginated with the returned nextCursor.

The messaging port is a backend persistence boundary, not a client authorization boundary. Resolve actorId/senderId from a verified SocialCore session on the server; never accept those identifiers as authoritative client claims. Keep the PostgreSQL service connection private. App-level RLS prevents cross-app access; membership checks in the adapter prevent access by non-participants. No message content is shared through the cross-app consent engine. Subscription or premium message quotas are intentionally not enforced by this foundation and can be added as a separate policy before calling sendMessage.

Apply migration 009 after migration 008 before using the messaging adapter.


## Per-app capabilities

Apply migration 016. Each application can enable or disable SocialCore modules and supported subfeatures independently. Capability updates are validated against dependencies (for example, `presence.lastSeen` requires `presence`; messaging requires friendships). A module cannot be disabled while an enabled feature depends on it. Defaults preserve the existing module behavior, while privacy-sensitive last-seen remains disabled.

Use the capability service from trusted backend administration code:

```ts
import { AppCapabilitiesService } from "@social-core/core";
import { PostgresAppCapabilitiesPersistence } from "@social-core/core/postgres";

const capabilities = new AppCapabilitiesService(new PostgresAppCapabilitiesPersistence(pool));
await capabilities.update(appId, {
  presence: false,
  "presence.lastSeen": false,
});
```

Pass the same checker to every capability-controlled service. `FriendshipService`, `MessagingService`, `NotificationsService`, `ModerationService`, and `PresenceService` now require an `AppCapabilityChecker` at construction and fail immediately if it is missing. The checker is evaluated on each operation, so changing an app's settings takes effect without rebuilding services. `presence.lastSeen` is enforced independently; disabled last-seen values are stripped from responses. Keep capability writes behind trusted server-side administration. Disabling a capability does not delete data; re-enabling it restores access to retained data. The capability catalogue is intentionally explicit: unknown keys are rejected, and adding a module requires defining its dependency and enforcement contract before exposing it.

## Tenant client facade

`runtime.client.moderation` exposes report submission and personal report/appeal history, plus reviewer queue, evidence, report decisions, enforcement actions, and appeal decisions. Reporter, appellant, reviewer, and action actor identities are derived from the verified principal. Reviewer operations require the corresponding app-scoped permissions (`reports.review`, `moderation.actions.execute`, `moderation.appeals.review`); the service also performs its own permission checks for reviewer actions. User operations use `reports.create`, `reports.read.own`, `moderation.appeals.create`, `moderation.appeals.read.own`, and `moderation.appeals.withdraw`.

`runtime.client.profiles` and `runtime.client.presence` expose authenticated profile and presence operations. They derive app/account identity from the verified request principal; heartbeat and disconnect also derive the SocialCore session ID from that principal. Required permissions are `profiles.read`, `profiles.manage`, `presence.read`, `presence.update`, and `presence.manage`. Use this facade from tenant-facing routes instead of calling lower-level services directly.

## Notification preferences and read receipts

The tenant facade exposes notification preference management and conversation read receipts. Use `runtime.client.notifications.listPreferences` and `setPreference` to read or change per-user delivery preferences. Use `markConversationRead` and `conversationReadState` for conversation-level read state. The facade derives the account and app from the verified principal.

Required permissions are `notifications.preferences.read`, `notifications.preferences.manage`, `notifications.readReceipts.update`, and `notifications.readReceipts.read`. Read-receipt operations also require the `notifications.readReceipts` capability to be enabled for the app.

## Presence

Apply migration 015 before using `PresenceService`. Heartbeats create per-session leases (90 seconds by default); multiple active sessions keep the account online until all leases expire or disconnect. Run `PostgresPresencePersistence.pruneExpiredLeases({ now, limit })` from a trusted scheduled worker to remove expired rows in bounded batches. Presence visibility defaults to accepted friends, with `everyone` and `nobody` options. Last-seen timestamps are hidden by default and can be enabled independently. Blocks in either direction suppress presence visibility. All records and friendship checks are app-scoped.

Resolve `appId` and `userId` from the verified server session. The heartbeat `sessionId` must be the SocialCore session identifier, not a client-generated identity; disconnect only the matching authenticated session. Keep the persistence adapter behind trusted backend code because RLS scopes data to an app, while viewer-specific privacy is enforced by the presence adapter query.

```ts
import { PresenceService } from "@social-core/core";
import { PostgresPresencePersistence } from "@social-core/core/postgres";

const presence = new PresenceService(new PostgresPresencePersistence(pool), { capabilities });
const lease = await presence.heartbeat({ appId, userId, sessionId: authenticatedSession.id });
const friends = await presence.friends({ appId, viewerId: userId });
```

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


## App-scoped authorization

Define roles with explicit permissions, assign them to app-local accounts, and check authorization on every protected server operation. Roles and assignments are scoped by `app_id`; there are no wildcard permissions or implicit administrator grants. A role assignment in one app never grants access in another. Role creation, assignment, and revocation must use the trusted SocialCore persistence connection; tenant SQL roles receive read-only visibility through RLS. Apply migration 006 before using `AuthorizationService`.

```ts
import { AuthorizationService } from "@social-core/core";
import { PostgresPersistence } from "@social-core/core/postgres";

const authorization = new AuthorizationService(persistence);
await authorization.defineRole({
  appId: "shelemkadeh" as AppId,
  roleId: "moderator",
  name: "Moderator",
  permissions: ["reports.review", "users.suspend"],
});
await authorization.assignRole({
  appId: "shelemkadeh" as AppId,
  appUserId,
  roleId: "moderator",
  assignedBy: "system",
});
const allowed = await authorization.authorize({
  appId: "shelemkadeh" as AppId,
  appUserId,
  permission: "reports.review",
});
```

The service is a policy primitive, not an HTTP middleware. Resolve the authenticated account from the verified session first; never accept `appUserId`, `assignedBy`, or permission decisions as trusted client claims. Enforce object ownership and resource-specific rules in the domain operation as well.

## Notifications and read receipts

Apply migration 010 after migration 009. `NotificationsService` provides an app-scoped notification inbox, unread counts, per-type preferences, mark-as-read operations, and conversation read watermarks. Read receipts use each conversation member's monotonic `last_read_sequence`, avoiding one receipt row per message.

A newly inserted message creates its recipient's in-app notification and an outbox event in the same PostgreSQL transaction. Idempotent message retries do not create duplicate notifications or outbox events. The default preference is enabled; an explicit disabled preference suppresses both inbox and outbox records for that notification type. The outbox uses leases and retry scheduling so a separate worker can deliver events at least once; downstream providers should use `eventId` or `eventKey` for idempotency. Provider delivery is intentionally an adapter responsibility and is not coupled to Telegram, email, or push services.

Resolve user IDs from verified server sessions. The `userId` passed to `markRead` and `markConversationRead` must be the authenticated acting account, never a target account selected by an administrator or client. Conversation read receipts are updated only for the matching conversation member. Administrative/moderation inspection, when implemented, must use a separate read-only path and must never invoke notification mark-as-read or conversation read-receipt operations on behalf of the inspected user. An administrator viewing a message therefore cannot clear the recipient's unread notification or advance that recipient's `last_read_sequence`; only the recipient's own authenticated action can do so. Integration tests cover this boundary. Do not expose outbox claiming or completion methods to untrusted clients. Notification and messaging data remain app-scoped and are not shared by cross-app consent.


## Moderation reports

Apply migration 011 after migration 010. `ModerationService` accepts reports against exactly one app-local account or message. Reporters can list only their own reports. Review queues and review actions require the app-scoped `reports.review` permission. Reports are isolated by `app_id`; descriptions are bounded and audit events record only the reason, target type, status, and resolution code—not message contents or evidence. A report review is serialized in a transaction and its audit event is appended to the per-app hash chain in that same transaction. A report review does not itself impose a penalty. Apply migration 012 for immutable message evidence and reviewer inbox/outbox alerts, then migration 013 for enforcement actions.

## Moderation actions

`ModerationService.act` requires the separate app-scoped `moderation.actions.execute` permission; `reports.review` alone is not sufficient. Supported actions are:

- `warn`: records a warning and notifies the affected account.
- `remove_message`: hides the message body from message history and conversation previews without overwriting the original row or captured report evidence. This action is not reversible.
- `restrict_messaging`: temporarily prevents the target account from sending messages; an expiry timestamp is required.
- `suspend_account`: temporarily blocks authenticated access, refresh-token rotation, and messaging; an expiry timestamp is required.
- `ban_account`: blocks authenticated access, refresh-token rotation, and messaging until a moderator revokes the action.

Every action is recorded in the app-scoped action ledger and the per-app hash-chain audit log. A reversal is a one-way update to the action's revocation fields plus a separate audit event; the original action is never deleted. Restrictions are app-scoped. The affected account receives an in-app notification and an outbox event in the same transaction. External delivery (Telegram, email, push) remains the host application's worker responsibility.

A trusted backend can inspect a target's action history with `ModerationService.actions` and reverse an eligible action with `ModerationService.revokeAction`. A trusted scheduled worker must call `PostgresPersistence.expireRestrictions({ now, limit })` periodically; enforcement also checks expiry timestamps directly, so an overdue worker does not keep an expired restriction active. Do not expose persistence worker methods to clients.

Example role permissions:

```ts
await authorization.defineRole({
  appId,
  roleId: "moderation-operator",
  name: "Moderation operator",
  permissions: ["reports.review", "moderation.actions.execute"],
});
```

The moderation APIs are backend operations. Resolve reporter, reviewer, and action actor IDs from verified SocialCore sessions; never accept them as authoritative client input. The admin interface and appeal workflow are intentionally separate from this persistence/core layer.


## Audit chain verification

`AuditChainVerificationService` verifies an app's complete PostgreSQL audit chain from the zero-hash anchor. It checks contiguous sequence numbers, every previous-hash link, each event's canonical SHA-256 digest, and the persisted chain head using a repeatable-read snapshot. The result identifies the first invalid sequence and failure category; run it from a trusted backend or scheduled integrity monitor, never expose unrestricted audit inspection to tenant clients. A valid result proves internal consistency of the currently stored chain, not protection against a privileged attacker who can rewrite the entire database and its head. Export signed checkpoints or immutable backups to provide an external trust anchor.

## Moderation appeals

Apply migration 014 after migration 013. Users may appeal their own warnings and messaging/account restrictions (message removals are not appealable). One appeal is allowed per action. Users can list and withdraw their own pending appeals. Review requires the separate `moderation.appeals.review` permission. A reviewer may uphold or overturn a pending appeal. Overturning atomically revokes the underlying action and any active restriction, then appends an audit event. Decisions are final in this initial version. Resolve appellant and reviewer IDs from verified server sessions; never accept them from client-controlled identity fields.

## SocialCore runtime and factory

The root package exports a PostgreSQL-backed runtime that wires the current service graph from one shared `pg.Pool`. Use `createSocialCore({ pool })` when the host owns pool lifecycle, or `createSocialCoreFromConnectionString({ connectionString })` when SocialCore should create and close its own pool. Call `await runtime.close()` during graceful shutdown; it is idempotent and only closes pools owned by the runtime.

The runtime exposes the app registry, capability service, authentication-session primitives, access-token authenticator, identity registry, authorization, profiles, friendships, messaging, notifications, moderation, presence, audit, audit-chain verification, and consent services. Identity linking is intentionally unavailable (`runtime.identityLinking === null`) until the host supplies an `AccountProofVerifier` that atomically verifies and consumes both account proofs. Provider credential verification and Telegram bot-token configuration remain host responsibilities; the runtime does not invent provider secrets or trust client-supplied identity/session identifiers.

```ts
import { createSocialCoreFromConnectionString } from "@social-core/core";

const social = createSocialCoreFromConnectionString({
  connectionString: process.env.DATABASE_URL!,
});

// During process shutdown:
await social.close();
```

The factory wires services but does not run migrations, start background workers, or expose an HTTP/API server. Apply migrations separately and run trusted outbox, moderation-expiry, and presence-cleanup workers under the host application's lifecycle.


## Runtime authentication

The runtime exposes `credentialVerification` and `authentication`, plus `authenticate()` and `authenticateTelegram()` entry points. Configure an explicit `credentialProviders` allow-list containing cryptographic provider verifiers. The runtime uses its PostgreSQL-backed nonce store by default; a custom `credentialNonceStore` can be supplied when needed. For Google, register `GoogleIdTokenVerifier` with the app's OAuth client IDs and matching issuer; generate a cryptographically random nonce on the server, store it before redirecting the user, and pass that exact expected nonce to `authenticate` after the ID token returns. Never accept a client-created nonce as proof of a login attempt.

Telegram login takes a server-configured `TelegramMiniAppVerifier` and the original raw `initData`; `runtime.authenticateTelegram` uses the runtime's PostgreSQL replay store automatically (migration 004 required). The bot token remains host configuration and must never be exposed to the client. Both login flows verify app status and the `identity` capability before account provisioning and session creation. App-local account IDs are generated by SocialCore and are never derived from provider subjects. Use `runtime.accessTokens.authenticate({ appId, accessToken })` for subsequent bearer-token authentication; derive the app ID from trusted routing/configuration, not an untrusted token claim.


## One-time OIDC nonce issuance

Migration 017 adds the PostgreSQL-backed one-time nonce store. By default, the runtime uses this store automatically; no external nonce adapter is needed. Before redirecting to Google/OIDC, call `await runtime.createCredentialNonce(appId)`, retain the returned nonce in the server-side login transaction, and pass that exact value as `expectedNonce` to `runtime.authenticate` after the provider returns. Nonces are 256-bit random values, stored only as SHA-256 digests, scoped to an app, expire after five minutes by default (configurable from 60 to 900 seconds), and are consumed atomically once. Never expose a nonce as an authorization credential or reuse it across login attempts. Apply migration 017 before using the default nonce store. A custom `credentialNonceStore` must implement both `consume` and `issue` to use the runtime issuance helper; otherwise issuance fails closed.


## Session management

The runtime session manager can list a user's active sessions within one app and revoke every other session while preserving the currently authenticated session. Always derive `appId`, `appUserId`, and `currentSessionId` from trusted server routing and the verified access-token session; never accept them as authoritative client input. The listing excludes revoked or expired sessions and returns only session identifiers and lifecycle timestamps—no token hashes, refresh-token data, IP addresses, or user-agent strings. Revocation updates the session and all its refresh tokens in one transaction. The count returned is the number of sessions newly revoked.

## Framework-neutral request guard

The runtime exposes `requestGuard` for HTTP adapters without depending on Express, Fastify, or NestJS. Pass the app ID selected by trusted server routing and the raw Authorization header. Use `authorizeRequest` to distinguish authentication failures from permission denials, or `runAuthorized` to ensure a protected operation is never invoked before both checks succeed:

```ts
const result = await social.requestGuard.runAuthorized({
  appId: routedAppId, // trusted host routing/configuration
  authorizationHeader: request.headers.authorization,
  permission: "messages.send",
}, async (context) => {
  const { appId, appUserId } = context.principal;
  return social.messaging.sendMessage({
    appId,
    senderId: appUserId,
    // conversationId, body, clientMessageId come from validated request data
  });
});

switch (result.status) {
  case "unauthenticated":
    return reply.code(401).send({ error: "unauthenticated" });
  case "forbidden":
    return reply.code(403).send({ error: "forbidden" });
  case "success":
    return reply.send(result.value);
}
```

`runAuthorized` passes only the immutable verified request context to the callback. It does not catch or rewrite domain errors; the host maps those errors to its own API response contract. The guard never accepts actor IDs from the request. Keep resource ownership checks in the domain operation. The host HTTP adapter remains responsible for header normalization, rate limiting, CSRF policy where applicable, response serialization, and attaching context to its own request object.


## Framework-neutral API error mapping

ApiErrorMapper lets the host explicitly register domain error classes with stable status codes, categories, and safe public messages. It does not infer status from error names or message text. Unknown errors are redacted to a generic 500 response; original messages and stacks are never serialized. The host remains responsible for registering domain errors and translating the result into its HTTP framework. Keep request-guard authentication and permission outcomes explicit.


### Default SocialCore error registry

Use `createSocialCoreApiErrorMapper()` to get the built-in explicit mappings for the domain errors currently exported by SocialCore. It maps validation to 400, authentication failures to 401, permission/capability denials to 403, missing resources to 404, and state conflicts to 409. Unknown errors still become a redacted 500 response. Host applications can create a separate `ApiErrorMapper` when they need custom public messages or additional domain error classes.

## Unified guarded API execution

`executeSocialCoreApiRequest` connects the request guard and API error mapper without binding SocialCore to an HTTP framework. It returns either a success containing the verified request context and operation value, or a standardized error envelope. Authentication and authorization failures become 401/403; thrown domain errors are mapped through the explicit error registry; unknown exceptions become a redacted 500. The helper never invokes the operation unless both guard checks pass.

```ts
import {
  createSocialCoreApiErrorMapper,
  executeSocialCoreApiRequest,
} from "@social-core/core";

const apiErrors = createSocialCoreApiErrorMapper();
const result = await executeSocialCoreApiRequest(
  social.requestGuard,
  {
    appId: routedAppId, // trusted server routing
    authorizationHeader: request.headers.authorization,
    permission: "messages.send",
  },
  ({ principal }) => social.messaging.sendMessage({
    appId: principal.appId,
    senderId: principal.appUserId,
    // validated resource and message fields
  }),
  apiErrors,
);

if (result.status === "error") {
  return reply.code(result.error.status).send(result.error.body);
}
return reply.send(result.value);
```

The helper catches operation exceptions only to map them into the safe API envelope. It does not serialize error instances, stacks, or original messages. The host remains responsible for input validation, rate limiting, HTTP serialization, and resource-level authorization.


### Integrated per-user API rate limiting

Pass an optional `rateLimit` policy to `runtime.executeApiRequest()` to enforce the PostgreSQL-backed token bucket after bearer authentication and permission checks, but before the protected operation runs. The subject is derived internally from the verified `principal.appUserId`; callers cannot override it. A denied request returns `status: "rate_limited"` with `retryAfterSeconds`, `limit`, `remaining`, and `resetAt`, allowing the HTTP adapter to return 429 and set `Retry-After`. Requests without this option retain the previous behavior. Keep policy values identical across all instances for a given app and policy key.

```ts
const result = await social.executeApiRequest({
  appId: routedAppId,
  authorizationHeader: request.headers.authorization,
  permission: "messages.send",
  rateLimit: { policy: { key: "messages.send", capacity: 20, refillPerSecond: 1 } },
}, ({ principal }) => social.messaging.sendMessage({
  appId: principal.appId,
  senderId: principal.appUserId,
  // validated message fields
}));

if (result.status === "rate_limited") {
  reply.header("Retry-After", String(result.retryAfterSeconds));
  return reply.code(429).send({ error: "rate_limited" });
}
```

The PostgreSQL runtime also exposes this integration as `runtime.executeApiRequest(input, operation)`. It uses the runtime's built-in `apiErrors` registry, which remains available as `runtime.apiErrors` for explicitly registering host-specific error classes. This is the recommended single entry point when using the standard SocialCore runtime; the standalone helper remains available for custom composition.


## Distributed rate limiting

Apply migration 018 before using the runtime rate limiter. The runtime exposes `rateLimits.consume()` backed by a PostgreSQL token bucket, so limits are shared across application instances and survive process restarts. Buckets are isolated by app, policy key, and a SHA-256 digest of the server-derived subject; raw subject identifiers are not stored. Define stable policy values centrally and keep subject derivation on the backend (for example, the authenticated `principal.appUserId` or a normalized client IP obtained from trusted proxy configuration).

```ts
const decision = await social.rateLimits.consume({
  appId: context.principal.appId,
  policy: { key: "messages.send", capacity: 20, refillPerSecond: 1 },
  subject: `user:${context.principal.appUserId}`,
});

if (!decision.allowed) {
  // Map to HTTP 429 and set Retry-After to decision.retryAfterSeconds.
}
```

The token bucket allows a burst up to `capacity`, then replenishes at `refillPerSecond`. A denied attempt does not consume tokens. Policies with the same app and key must use consistent capacity/refill settings across all application instances. The host HTTP adapter remains responsible for choosing the correct policy, deriving trusted subjects, setting response headers, and deciding whether to rate-limit before or after authentication. Never use client-supplied app IDs or user IDs as rate-limit scope. The trusted maintenance adapter exposes `rateLimitPersistence.prune({ olderThan, limit })`; run it periodically to remove stale buckets in bounded batches.


## Background maintenance

The runtime exposes a trusted maintenance facade for bounded cleanup batches. Run it from a server-side scheduler or worker, never from tenant-facing requests. Presence leases are pruned against the current clock; rate-limit buckets are pruned only when older than the retention cutoff you explicitly provide. All operations support bounded batches and use PostgreSQL row locking with `SKIP LOCKED`, so multiple workers can run concurrently. Expired OIDC credential nonces and Telegram initData replay digests are removed; unexpired authentication artifacts are retained. `pruneSecurityArtifacts({ limit })` runs this cleanup independently, and `runBatch` includes it alongside presence and rate-limit cleanup.

```ts
const presenceRows = await socialCore.maintenance.prunePresence({ limit: 1000 });
const rateLimitRows = await socialCore.maintenance.pruneRateLimits({
  olderThan: new Date(Date.now() - 24 * 60 * 60 * 1000),
  limit: 1000,
});
```

Keep retention policy under host-application control. Cleanup does not delete user content, audit events, moderation evidence, or account records.


## Runtime readiness

Use `socialCore.health.check()` for an application readiness probe. It checks out an exclusive pool client, starts a read-only transaction, applies a transaction-local PostgreSQL `statement_timeout`, and executes `SELECT 1`. The overall operation also has a hard client-side deadline (3000ms by default; configure `healthCheckTimeoutMs` between 100ms and 30000ms). If a driver query remains pending beyond that deadline, its checked-out connection is destroyed so the query cannot continue on a pooled connection. Transaction-local configuration is automatically discarded at transaction end. The probe returns only a stable status, database availability, and check timestamp; driver errors and connection details remain redacted. A closed runtime reports `not_ready`. Keep liveness checks separate from readiness checks in the host HTTP server.


## Graceful runtime shutdown

`runtime.close()` first marks the runtime unavailable for new calls to `runtime.executeApiRequest()`, which then return a redacted 503 `SERVICE_UNAVAILABLE` result. Active API executions, readiness checks, maintenance operations, and public runtime authentication helpers (`authenticate`, `authenticateTelegram`, `authenticateRequest`, and `createCredentialNonce`) are allowed to finish; shutdown waits for them before closing a pool owned by the runtime. New readiness checks report `not_ready`, and new maintenance or authentication-helper operations are rejected after shutdown begins. Concurrent `close()` calls share the same shutdown promise. If the pool is caller-owned, it remains open, but the runtime still drains these managed operations. Direct calls to individual service properties are not lifecycle-gated; route production API traffic through `executeApiRequest()` and maintenance through `runtime.maintenance` when you need this shutdown guarantee.


## Notification outbox lease ownership

Apply migration 019 before deploying workers that claim notification outbox events. Each claim returns a lease token; workers must pass that exact token and the current time to completion or retry operations. Acknowledgements are accepted only while the matching lease is still valid. If a lease expires and another worker reclaims the event, the previous worker is fenced out and cannot complete or reschedule it. Delivery remains at-least-once: external providers should use the event ID or event key as their idempotency key.


## Notification outbox worker

Apply migration 020 before enabling the managed worker. Supply a trusted `notificationDeliveryHandler` when creating the runtime; the runtime then exposes `notificationOutboxWorker`. Call `start()` once during server startup and await `runtime.close()` during shutdown; close stops polling, waits for the active batch, drains managed operations, and only then closes an owned pool. Without a delivery handler, the worker is `null` and no background delivery is started.

The worker claims bounded batches and processes events sequentially. Failed deliveries use capped exponential backoff with jitter. After the configured maximum attempts, the event is moved to the dead-letter state and excluded from future claims; inspect/replay dead letters through the trusted `runtime.notificationOutboxOperations` API. It provides app-scoped, cursor-paginated summaries (without payloads) and a requeue operation. Requeue resets attempts/backoff and appends an audit event atomically. Keep this API behind operator-only backend access; never expose it to tenant clients. Delivery is at-least-once, not exactly-once: the handler must pass `event.eventId` or `event.eventKey` as the provider idempotency key. Configure the lease duration longer than the provider's maximum request timeout; a lease that expires during delivery can be reclaimed by another worker.

```ts
const social = createSocialCoreFromConnectionString({
  connectionString: process.env.DATABASE_URL!,
  notificationDeliveryHandler: async (event) => {
    await provider.send({
      recipientId: event.recipientId,
      type: event.eventType,
      payload: event.payload,
      idempotencyKey: event.eventId,
    });
  },
});

void social.notificationOutboxWorker?.start();
// During shutdown:
await social.close();
```


## Notification outbox monitoring

The trusted `runtime.notificationOutboxOperations.getStats({ appId })` API returns app-scoped counts for pending, ready, scheduled, leased, dispatched, and dead-lettered events, plus the creation time of the oldest pending event. Use these values for operator dashboards and alerting, such as sustained pending growth or increasing oldest-pending age. Statistics are a point-in-time aggregate, not a delivery guarantee; never expose this operational endpoint to tenant clients.

See [trusted API boundary](docs/trusted-api-boundary.md) for the distinction between tenant-facing facades and privileged in-process APIs, including the operator authentication boundary.

## Tenant-facing and operational facades

### Minimal runtime setup

Create one runtime in the backend process, use the same PostgreSQL database for its trusted persistence connection, and close it during application shutdown. Run migrations before starting the application. Resolve `appId` from trusted server-side routing and pass the raw bearer authorization header to `runtime.client` methods.

```ts
import { createSocialCoreFromConnectionString } from "@social-core/core";

const social = createSocialCoreFromConnectionString({
  connectionString: process.env.SOCIAL_CORE_DATABASE_URL!,
});

// Example inside a backend route; appId comes from trusted host routing.
const result = await social.client.profiles.get({
  appId: appIdFromTrustedHost,
  authorizationHeader: request.headers.authorization,
});

// On process shutdown:
await social.close();
```

Keep the runtime server-side. Never import it into browser or Telegram WebApp client code; only expose your own HTTP endpoints that call its tenant facade.


Prefer `runtime.client` for tenant-facing application operations. It exposes the supported account-facing operations for sessions, profiles, presence, friendships, private messaging, notifications, and moderation reports/appeals. Every method authenticates the bearer token, checks its fixed permission, and derives `appId` and actor identity (including the current session where needed) from the verified principal; callers cannot override actor identifiers.

```ts
const result = await runtime.client.messaging.sendMessage({
  appId: appIdFromTrustedHostMapping,
  authorizationHeader: request.headers.authorization,
  recipientId,
  clientMessageId,
  body,
});
if (result.status === "error") {
  // Map result.error.status and result.error.body to the HTTP response.
}
```

The facade expects app-scoped permissions to be assigned through RBAC. The main permission groups are `sessions.read`/`sessions.revoke`, `profiles.read`/`profiles.manage`, `presence.read`/`presence.update`/`presence.manage`, `friendships.request`/`friendships.respond`/`friendships.block`/`friendships.read`, `messaging.send`/`messaging.create`/`messaging.read`/`messaging.manageHistory`, `notifications.read`/`notifications.manage`, and moderation permissions `reports.create`, `reports.read.own`, `reports.review`, `moderation.appeals.create`, `moderation.appeals.read.own`, `moderation.appeals.withdraw`, `moderation.appeals.review`, and `moderation.actions.execute`. Grant only the permissions required by each app role.

Use `runtime.admin` only from trusted operational code. It currently exposes notification outbox dead-letter listing/requeue and statistics. Never mount this facade on tenant-facing routes.

The legacy direct service properties (`runtime.messaging`, `runtime.friendships`, etc.), `runtime.persistence`, and the underlying database pool remain trusted in-process APIs for migration and advanced integrations. They accept explicit identifiers and do not establish that an actor ID came from an authenticated principal. Keep them out of request DTOs and untrusted plugin/extension code. This staged facade does not yet remove or make the legacy APIs private.


### Session management through the tenant facade

The authenticated tenant API exposes session listing and revocation without accepting account or current-session identifiers from the caller:

```ts
const sessions = await runtime.client.sessions.list({ authorizationHeader });
await runtime.client.sessions.revoke({ authorizationHeader, sessionId });
await runtime.client.sessions.revokeOthers({ authorizationHeader });
```

The current session is derived from the verified access token context. The caller can revoke only sessions belonging to that same app-local account. Grant `sessions.read` and `sessions.revoke` explicitly through the app's RBAC configuration.



Friendship tenant facade operations include `cancelRequest`, `removeFriend`, and `listRequests` in addition to request/response, blocking, and friend listing. They derive the acting account from the verified request principal.
