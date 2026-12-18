# Security threat model

Status: stage 16 baseline review  
Scope: SocialCore V2 runtime, tenant facade, PostgreSQL adapter, migrations, CI workflows, and integration guidance.

## Security objectives

1. Prevent cross-application and cross-account data access.
2. Prevent caller-controlled identity, tenant, or authorization context from becoming trusted.
3. Keep credentials, refresh tokens, and sensitive user content out of logs and audit metadata.
4. Preserve authorization and rate-limit checks before protected operations.
5. Make security regressions visible on the active development branch.

## Assets

- Access and refresh credentials; OIDC nonces; Telegram initData replay markers.
- App-local accounts, global identities, sessions, profiles, messages, friendships, presence, notifications, moderation records, and audit events.
- App registry, capability configuration, role definitions/assignments, migration history, and operational outbox data.
- PostgreSQL service, control-plane, migration, and tenant-role credentials.
- CI permissions, workflow definitions, dependency graph, and release artifacts.

## Trust boundaries

| Boundary | Trusted input | Untrusted input | Required control |
|---|---|---|---|
| HTTP host to SocialCore | App selected by server-side routing; validated Authorization header | Body/query app IDs, actor IDs, role claims | Use `runtime.client`; derive principal from verified session |
| Tenant facade to domain services | Immutable request principal | Caller-supplied sender, actor, reviewer, session, or app IDs | Facade derives identity and app scope; permission checked per operation |
| Backend to privileged runtime APIs | Authenticated operator/job identity | Network caller or tenant user | Keep `runtime.admin`, raw services, persistence, pools, and outbox operations private to trusted backend composition |
| Backend to PostgreSQL | Service or control-plane credential | Browser/client/tenant credential | Separate credentials; least privilege; tenant roles cannot own tables or bypass RLS |
| Tenant SQL to tenant data | `session_user` mapped to one app | Session variables and caller-selected tenant IDs | Forced RLS and role-to-app mapping |
| CI to repository | Read-only workflow token by default | Untrusted workflow changes and dependency updates | Minimal permissions, pinned third-party actions, protected review/merge process |

## Threat analysis

### T1 — Tenant or actor spoofing

Threat: A caller changes `appId`, `appUserId`, sender, reviewer, or session identifiers to access another tenant or act as another user.

Controls:
- `RequestContextFactory` creates a frozen principal from an authenticated access-token session.
- `SocialCoreRequestGuard` authorizes using only the verified principal.
- `SocialCoreClient` derives actor and tenant identifiers from that principal.
- PostgreSQL RLS maps a tenant login through `session_user`, not a caller-controlled setting.

Residual requirement: The host must select `appId` from trusted routing/configuration. Never forward a tenant ID directly from request payloads.

### T2 — Privileged API exposure

Threat: A host accidentally publishes trusted in-process services as public endpoints, allowing callers to assign roles, alter global identity links, inspect operational data, or bypass facade authorization.

Controls:
- The public integration boundary is `runtime.client`.
- `runtime.admin`, `runtime.persistence`, raw domain services, database pools, audit verification, and notification outbox operations are documented as trusted-only.
- Reviewer operations have dedicated app-scoped permissions.

Residual risk: These lower-level objects remain accessible to code holding the runtime instance. SocialCore does not provide operator authentication, HTTP routing, or process-level isolation. Integrators must encapsulate the runtime and authorize administrative jobs independently. Do not treat TypeScript visibility or naming as a security boundary.

### T3 — Credential theft, replay, and session fixation

Threat: Stolen bearer/refresh tokens or replayed external-provider assertions are used to impersonate an account.

Controls:
- Opaque access and refresh tokens are generated using cryptographic randomness.
- Only token hashes are persisted.
- Refresh rotation is atomic; reuse revokes the token family.
- Access tokens are short-lived and checked against active sessions.
- OIDC nonces are one-time, app-scoped, and expiry-bound.
- Telegram initData replay digests are atomically consumed.

Operational requirements: TLS at every network boundary; never log Authorization headers, raw tokens, initData, or nonce values; rotate credentials after suspected compromise.

### T4 — Cross-tenant database access

Threat: A tenant login reads or changes another app's rows, manipulates tenant context, or reaches operational tables.

Controls:
- Tenant roles are separate LOGIN roles, non-owner, NOINHERIT, and NOBYPASSRLS.
- RLS is enabled and forced on tenant-granted tables.
- Tenant identity is derived from the authenticated database role mapping.
- Operational tables and sensitive global identity operations are not granted to tenant roles.
- Audit events are append-only for tenant access.

Operational requirements: Never use a superuser or BYPASSRLS account for application traffic. Keep migration, control-plane, service, and tenant credentials separate.

### T5 — Authorization bypass and privilege escalation

Threat: A caller self-assigns a privileged role or invokes a protected operation without the required permission.

Controls:
- Public facade methods use fixed permission identifiers.
- Authorization is evaluated before domain execution.
- Role administration is trusted-only and must be guarded by an operator authorization layer.
- Tenant facade tests assert that caller-supplied actor fields are ignored.

Residual risk: `assignedBy` is audit attribution, not proof of administrator identity. Do not expose `AuthorizationService.defineRole/assignRole/revokeRole` to tenant callers.

### T6 — Abuse and resource exhaustion

Threat: Automated callers exhaust database, worker, or API resources.

Controls:
- Default API token bucket is enabled unless explicitly disabled by trusted deployment configuration.
- Rate-limit subject hashes include app, policy, and server-derived account identity.
- Limits and costs are bounded.
- Database operations use bounded pagination and cleanup batches.

Operational requirements: Configure edge-level IP/network limits, request-body size limits, connection limits, timeouts, and queue backpressure. Application account limits do not replace edge protection.

### T7 — Audit tampering or sensitive-data leakage

Threat: An attacker alters or deletes audit history, or secrets/PII are copied into metadata.

Controls:
- Audit events use a per-app hash chain and transactional sequence allocation.
- PostgreSQL blocks event UPDATE/DELETE.
- Tenant RLS isolates event visibility.
- Audit metadata rejects sensitive key names and bounds values.

Residual risk: A database owner/superuser can alter both events and database objects. Hash chaining detects ordinary tampering; it is not an external immutable archive or a defense against a fully compromised database administrator. Export checkpoints to independently controlled storage for high-assurance deployments.

### T8 — CI and dependency supply-chain compromise

Threat: A compromised action or dependency executes code with repository write permissions or hides security regressions on the development branch.

Controls:
- Workflows default to read-only repository contents permission.
- Third-party checkout/setup actions in the PostgreSQL workflow are pinned to immutable commit SHAs.
- Dependency audit runs in root CI.
- CodeQL and root CI now include `v2-development` as a push and pull-request target.

Operational requirements: Review Dependabot changes; do not grant workflow write permissions without a documented need; pin new third-party actions to verified SHAs; protect the default branch and require review for workflow changes.

## Reviewed findings and disposition

| Finding | Severity | Disposition |
|---|---|---|
| Root CI and CodeQL did not run on `v2-development` | High process risk | Fixed: add development branch to push and PR triggers |
| PostgreSQL workflow used mutable major-version action tags | Medium supply-chain risk | Fixed: pin checkout and setup-node to immutable SHAs |
| PostgreSQL workflow path filters omitted root runtime, tests, migrations, scripts, and security docs | High process risk | Fixed: include root security-sensitive paths |
| Privileged runtime objects are reachable by trusted in-process code | High integration risk | Documented boundary; host encapsulation and operator authorization remain mandatory |
| Tenant isolation depends on deployment role grants and separate credentials | High deployment risk | Documented; verify role posture and RLS in deployment acceptance tests |

## Deployment acceptance checklist

- [ ] Public routes call only `runtime.client` for tenant-originated requests.
- [ ] App identity is selected by trusted server routing, not request payloads.
- [ ] Operator/admin routes authenticate operators and authorize each operation.
- [ ] Raw services, pools, persistence, audit verification, and outbox operations are not exposed to tenants or plugins.
- [ ] Tenant logins are unique per app, non-owner, NOINHERIT, and NOBYPASSRLS.
- [ ] Migration, service, control-plane, and tenant database credentials are distinct.
- [ ] TLS, secret storage, rotation, request limits, body limits, and database connection limits are configured.
- [ ] Logs and traces redact credentials, authorization headers, message bodies, and provider assertions.
- [ ] CI, dependency audit, PostgreSQL integration tests, and CodeQL run on the intended branches.
- [ ] Production backups and audit checkpoints are stored independently from the primary database.

## Out of scope

This review is a source-level architecture and regression-control review. It is not a third-party penetration test, production infrastructure assessment, compliance certification, or proof against compromised host processes, database superusers, or malicious maintainers.
