# SocialCore — Architecture Decision

- Status: Accepted for the extraction foundation
- Date: 2026-12-15
- Repository: `sanona611/social-core`
- Initial implementation: TypeScript domain package

## Goals

Build a reusable social core that can serve ShelemKadeh and future games without coupling its domain model to Telegram, a particular game, or a particular client framework.

## Identity model: hybrid

1. **App account** is the operational account inside one game. It owns that game's profile, friends, conversations, presence, moderation state, and game statistics.
2. **Global identity** is optional. It can link multiple app accounts only after the user proves control of each account and explicitly approves the link.
3. **External identity** is a verified login credential (Telegram, Google, Apple, email, passkey, phone, or a future provider). Provider subjects are credentials, not SocialCore user IDs.

An app account may remain standalone forever. A global identity is not required for sign-up, login, or use of any single game.

## Application registry

- Each consuming game or application is registered with a stable `AppId` and unique URL-safe slug.
- Registration starts applications in the active state. Suspended applications cannot be treated as active by application services.
- The registry exposes a persistence port; database-specific code belongs in an adapter.
- The database must enforce unique constraints on `app_id` and `slug` to prevent concurrent duplicate registration.
- App identifiers and slugs are immutable after registration in this foundation phase.

## Selective sharing

- Default: deny cross-app access.
- Consent is scoped to the user + source app + target app + one permission + policy version.
- Permissions are independently granted and revoked.
- Profile consent does not grant friend-list, online-presence, or statistics consent.
- Messages, conversations, message reports/evidence, account restrictions, and admin audit logs are never cross-app shareable through this consent mechanism.
- Revocation blocks future reads immediately. Previously copied data must be handled under an explicit deletion/retention policy; revocation cannot be represented as if it erases all historical copies automatically.

## Isolation and authorization

- Every app-owned record is scoped by `app_id` and references an app-local `app_user_id`.
- Database constraints and server-side authorization enforce tenant boundaries. Filtering in the UI is insufficient.
- Credentials are unique by provider/issuer + subject and can be linked only through a verified, audited flow.
- Never auto-merge accounts by matching email, username, display name, or Telegram profile fields.
- Account linking/unlinking, consent grants/revocations, and privileged cross-app reads are auditable.
- Secrets and provider tokens remain in the owning app's server environment; they are not exposed to clients or other apps.

## Deployment and integration

Start as a modular TypeScript package and run inside the consuming application's backend (modular monolith). Do not introduce a separate service, database, or network hop in the first phase.

Future integrations:
- TypeScript games: package/SDK.
- Other languages: authenticated HTTP API and WebSocket interface.
- Each game receives its own app registration and server-side credentials.

## Extraction sequence

1. Establish domain contracts and architecture tests.
2. Add app registry and verified identity/account-linking ports (app registry and account-linking domain service implemented; database adapters remain pending).
3. Add consent evaluation and audit contracts (domain service implemented; persistent adapters remain pending).
4. Extract profiles and usernames while preserving existing API behavior.
5. Extract friendships, blocks, and presence.
6. Extract messaging, reports, and moderation.
7. Add a stable public API/SDK and validate isolation with a second sample app.

## Non-goals for the first phase

- No database migration.
- No production account linking or consent enforcement until concrete proof-verification, transactional database adapters, and authorization checks are implemented and security-tested.
- No second deployment or microservices.
- No changes to existing user records or message history.
