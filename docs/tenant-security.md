# Tenant database security

For the complete connection topology and privilege boundary, see [PostgreSQL deployment model](postgres-deployment.md). This page describes the tenant-role RLS path.

Migration `002_tenant_security.sql` adds row-level security (RLS) and binds each tenant login to one app using `session_user`. It deliberately does not trust a caller-supplied session variable such as `app.current_id`, because a tenant role could change that value itself.

## Role model

- Run migrations as the database owner/migration role.
- Keep the SocialCore backend service on a separately protected trusted connection. The service performs cross-app identity linking, consent writes, app registry changes, and audit appends.
- Give each consuming application its own PostgreSQL LOGIN role. Never share a tenant login between applications.
- Tenant roles must be `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`, must not own tables, and must not be members of the trusted service or migration roles.
- Never put a tenant database credential in a browser, Telegram Mini App, or other client.

## Provision one tenant role

Run as a database administrator after the app has been registered in `social_apps`. Replace the example role and app ID. Use `\password shelemkadeh_runtime` in interactive psql to set its password without putting the password in shell history.

```sql
CREATE ROLE shelemkadeh_runtime
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOBYPASSRLS;

GRANT CONNECT ON DATABASE social_core TO shelemkadeh_runtime;
GRANT USAGE ON SCHEMA public TO shelemkadeh_runtime;

GRANT SELECT ON
  social_apps,
  social_app_accounts,
  social_consents,
  social_consent_audit,
  social_audit_events,
  social_audit_chain_heads,
  social_external_identities
TO shelemkadeh_runtime;

GRANT INSERT, UPDATE ON social_app_accounts TO shelemkadeh_runtime;

INSERT INTO social_app_runtime_roles(role_name, app_id)
VALUES ('shelemkadeh_runtime', 'shelemkadeh')
ON CONFLICT (role_name) DO UPDATE SET app_id = EXCLUDED.app_id;

-- Required after migration 025 for the player save API.
GRANT SELECT, INSERT, UPDATE ON social_player_game_data TO shelemkadeh_runtime;
```

The account policies allow the tenant to read its own local accounts and create/update only unlinked accounts. A tenant cannot set or change `global_user_id`; that operation belongs to the trusted SocialCore service. Tenant roles have read-only access to consent, audit metadata, and external identity records scoped to their app, and no direct access to global identities or identity-link audit records. External identity attach/detach operations are restricted to the trusted SocialCore service connection.

## Verify the role

Connect using the tenant's own login and run:

```sql
SELECT session_user, social_current_app_id();
SELECT app_id FROM social_apps;
SELECT app_id, app_user_id, global_user_id FROM social_app_accounts;
```

The function must return the mapped app ID. Queries must return only that app's rows. An unregistered role returns NULL and sees no rows through RLS. Attempting to insert an account with a non-NULL `global_user_id` must fail.

## Operational notes

- The migration is additive. Existing tables are not rewritten.
- RLS is not a substitute for application authorization. Keep service credentials server-side and enforce app/user authorization before service operations.
- PostgreSQL superusers and roles with `BYPASSRLS` bypass row policies. Never use either for tenant connections.
- Migration 025 grants `SELECT, INSERT, UPDATE` on `social_player_game_data` to roles already present in `social_app_runtime_roles` when that migration runs. For every tenant role provisioned later, apply the explicit Game Data table grant shown above after registering the role mapping. No other Game Data privileges are required.
- The current adapter remains a trusted service adapter; tenant-facing direct SQL connections must use the per-app roles.

## Game Data player saves (migration 025)

Migration `025_player_game_data.sql` creates one bounded JSONB save document per app-local player and enables forced RLS. The policy scopes reads and writes to the app mapped to `session_user`. Existing mapped tenant roles receive `SELECT, INSERT, UPDATE` during migration; newly created tenant roles need the same explicit table grant in the provisioning procedure above. Do not grant `DELETE`, `TRUNCATE`, or table ownership to tenant roles. The generic player save document is not an authoritative wallet, purchase, or item-ownership ledger; those require trusted backend operations and dedicated transactional domain tables.

## Authentication session storage (migration 003)

Migration `003_authentication_sessions.sql` creates opaque session and refresh-token storage. It stores only SHA-256 token hashes, supports refresh-token rotation and family-wide revocation on reuse, and scopes session visibility to the mapped tenant app. Tenant SQL roles receive no write privileges on these tables. Session creation, rotation, and revocation must run through the trusted SocialCore backend connection; never expose that connection to a client. Apply migration 003 after migrations 001 and 002.
