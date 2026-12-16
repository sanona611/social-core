# Admin Console

The repository includes a static, read-only operator console in `admin-console/`.
It is intentionally separate from the Social Core runtime and never connects to PostgreSQL.

## Current API contract

The browser expects these same-origin GET routes:

- `/admin/apps/:appId/messages?limit=50&offset=0&search=...`
- `/admin/apps/:appId/conversations?limit=50&offset=0&search=...`

Message requests may also include ISO-8601 `from` and `to` query parameters.
Successful responses use `{ "data": { "items": [], "limit": 50, "offset": 0 } }`.

The routes must invoke `AdminMonitoringApi.handle()` with the HTTP method, pathname,
query parameters, a server-generated correlation ID, and the opaque host request.
Map its `status` and `body` to the HTTP response.

## Required host integration

The package deliberately does not invent an administrator identity system. The host
application must provide `AdminMonitoringAuthenticator` using its own trusted,
server-side administrator session. It must return an administrator ID and an explicit
allow-list of Social Core app IDs. Never derive this allow-list from query parameters,
headers controlled by the browser, or request bodies.

Recommended deployment:

1. Serve `admin-console/` as static files behind the same-origin authenticated admin
   session. Do not expose it as a public management surface.
2. Protect both API routes with the same secure session middleware (HttpOnly, Secure,
   SameSite cookies; CSRF protection if the host uses cookie-authenticated state-changing
   routes elsewhere).
3. Pass the verified administrator and server-owned app allow-list to the API
   authenticator. The API performs a second app-scope check and records successful,
   denied, and failed reads in the audit log.
4. Keep the console read-only. Do not expose database credentials to the browser.
5. Apply normal reverse-proxy TLS, security headers, rate limits, and access logging.

## Local static preview

The console can be previewed as static files, but data requests will fail until the
host mounts the API routes and provides an authenticated administrator session.
For example, from the repository root:

```bash
npx --yes serve admin-console
```

Set the App ID in the console and open it through the host that serves the API routes.
The static preview alone is not a functioning authenticated admin deployment.
