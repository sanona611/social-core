# Trusted API and tenant boundary

## Tenant-facing entry point

Use `runtime.client` for requests originating from end users or other untrusted callers. Its operations authenticate the bearer token, authorize a fixed permission, and derive tenant and actor identifiers from the verified principal.

Do not accept `appId`, `appUserId`, sender, requester, moderator, reviewer, or current-session identifiers from an HTTP body, query string, or untrusted plugin payload. Resolve the app from trusted server routing and pass the bearer token to the facade.

## Trusted in-process APIs

The runtime also exposes domain services, persistence adapters, and operational services for composition and trusted backend jobs. These are not tenant authorization boundaries. They accept explicit actor and tenant identifiers because they are lower-level application services.

Never mount these objects directly on public routes, expose them to client-side code, or pass them to untrusted plugins. In particular:

- `runtime.persistence` and the underlying pool are infrastructure-level trusted access.
- `runtime.authorization` role definition/assignment/revocation is an administrative operation. The `assignedBy` field is audit attribution, not proof of administrator identity.
- `runtime.admin` is a trusted construction boundary, not a self-authenticating admin API. Protect it with a separate operator authentication/authorization layer before exposing it to any network caller.
- Notification outbox dead-letter operations are operational functions and must not be available to tenant users.

## Database connection boundary

Use the trusted service database connection for SocialCore's persistence adapter and background workers. Use per-app tenant SQL logins only for explicitly tenant-scoped direct SQL integrations covered by the RLS deployment model in [PostgreSQL deployment](./postgres-deployment.md). Do not assume that application-level facade authorization replaces database isolation.

## Session operations

`runtime.client.sessions` derives app/account/current-session identifiers from the authenticated principal. It supports listing active sessions, revoking one owned session, and revoking all other sessions. Permissions are `sessions.read` and `sessions.revoke`.

## Security status

The tenant facade covers sessions, profiles, presence, friendships, messaging, notifications, and user-facing moderation reports/appeals. Reviewer operations are available only when the authenticated principal has the corresponding app-scoped permission. The facade reduces accidental actor-ID spoofing at the intended public entry point. It does not make lower-level services safe for untrusted callers, nor does it provide operator authentication, network routing, or a complete HTTP server. Those boundaries remain the responsibility of the integrating application.
