# Social Playground — Telegram Bot

A small, button-based Telegram bot for exercising Social Core with real Telegram accounts. It uses the existing Social Core PostgreSQL schema and does not require a Mini App or a public HTTP server: grammY long polling makes outbound Telegram Bot API requests.

## What is included

- Telegram bot onboarding and app-local Social Core account provisioning.
- A signed, short-lived backend assertion for bot-based Telegram identity.
- One-time Social Core credential nonce consumption.
- Profile creation and username registration.
- Username lookup, friend requests, accepting requests, friends list, removing friends, blocking and unblocking users.
- Private messaging and conversation listing.
- Telegram update IDs are used as message idempotency keys, so redelivery of the same Telegram update cannot create a duplicate message. A distinct Telegram update remains a distinct send.
- Reply keyboard and inline action buttons.
- Generic user-facing error responses for failed updates; internal exception details are not sent to users or written to logs.
- Notification delivery uses the shared Social Core outbox with at-least-once semantics and bounded retry/dead-letter handling. Telegram `sendMessage` has no provider idempotency key, so a rare duplicate notification remains possible if Telegram accepts a send but the worker loses the acknowledgement before recording delivery.

## Security model

Telegram Bot API updates are received over the authenticated bot polling connection. The backend never accepts a Telegram ID from a user-supplied command as proof of identity. Instead, it takes the sender ID from the trusted update, creates a Social Core one-time credential nonce, signs a 120-second assertion with `BOT_ASSERTION_SECRET`, and passes it through Social Core's configured provider verifier. Social Core validates the signed claims and atomically consumes the nonce before provisioning the account.

The assertion secret, bot token, database credentials, and access tokens must remain server-side. Do not log them or commit `.env`. The sample caches access tokens in process memory with a bounded least-recently-used cache (10,000 accounts, 24-hour cache TTL); expired access tokens are never reused, and a restart causes users to authenticate again on their next interaction. Conversation callback aliases are also bounded and expire after 30 minutes. Concurrent updates for the same Telegram account share one in-flight authentication operation, preventing redundant nonce creation and session issuance. Failed authentication attempts are not cached, so a later update can retry.

## Requirements

- Node.js 20+
- PostgreSQL 14+
- Social Core migrations 001–022 applied to the target database.
- A bot token created with Telegram's official @BotFather.
- A working local SOCKS5 proxy if Telegram is not directly reachable.

## Setup

Run from this directory:

```bash
cp .env.example .env
```

Set `TELEGRAM_BOT_TOKEN`, `SOCIAL_CORE_DATABASE_URL`, and a randomly generated `BOT_ASSERTION_SECRET` (at least 32 bytes). The default `TELEGRAM_PROXY_URL` is `socks5h://127.0.0.1:1821`; change it if your local SOCKS5 listener uses another address. Use a database role appropriate for the Social Core runtime; do not expose a migration/admin connection to the bot process.

Then:

```bash
npm install
npm run build
npm start
```

The SOCKS5 agent is attached directly to grammY's Bot API HTTP client. Shell variables such as `HTTPS_PROXY` are not required.

For local development use `npm run dev`.

Open the bot in Telegram and send `/start`. Use multiple Telegram accounts to test:

1. `/username your_unique_name`
2. `/find another_users_name`
3. Accept the request using the recipient's `/requests` command.
4. `/message another_users_name Hello`
5. `/inbox`
6. `/remove username` to remove an existing friend.
7. `/block username` and `/unblock username` to manage blocked users.

Messages are in this bot's private conversation workflow, not Telegram-to-Telegram DMs.

## Deployment topology and replica limits

Run exactly one active instance of this Telegram bot while it uses grammY long polling. Telegram's `getUpdates` polling is not a horizontally scalable consumer group: starting multiple pollers for the same bot token can cause polling conflicts and unreliable update ownership. The in-memory access-token and conversation-alias caches are also local to one process, and the admin authentication limiter is process-local. Do not treat these maps as shared session state or distributed abuse protection.

The Social Core PostgreSQL notification outbox itself is safe for concurrent workers: row claiming uses leases and `SKIP LOCKED`, so separate worker processes do not ordinarily claim the same event at once. That does not make the entire sample multi-replica safe. If the deployment needs horizontal bot scaling, first replace long polling with a webhook ingress and durable update delivery/coordination, move any cross-request state that must survive routing to shared storage, and enforce admin limits at a shared trusted edge. Keep notification handlers idempotent because outbox delivery is at-least-once.

The optional Mini App uses persistent Social Core sessions, PostgreSQL-backed rate limits, and database presence leases, so its request paths are designed to work across HTTP server instances when deployed behind a correctly configured load balancer. This does not remove the single-active-poller restriction for the bot process. The sample starts both together; split their lifecycle and deployment units before scaling the Mini App independently.

## Current MVP boundary

The bot is a functional integration sample, not a hosted service. It uses long polling and must remain running. It intentionally does not include group chat, feeds, public posts, Google login, or moderation workflows.


## Read-only admin console

The repository root contains a static operator UI in `../../admin-console`. The Telegram
sample can serve it together with the authenticated monitoring API. This integration is
opt-in and binds to loopback by default.

Add these values to `.env`:

```dotenv
ADMIN_CONSOLE_ENABLED=true
ADMIN_CONSOLE_USERNAME=admin
ADMIN_CONSOLE_PASSWORD=<a unique random password of at least 32 characters>
ADMIN_CONSOLE_HOST=127.0.0.1
ADMIN_CONSOLE_PORT=8787
```

Start the bot normally, then expose `http://127.0.0.1:8787` only through a TLS reverse
proxy or an SSH tunnel. The browser uses HTTP Basic authentication; do not expose this
port directly to the public internet or use it without HTTPS. The server authenticates
every request, grants access only to this sample's app ID, and writes monitoring reads
to the audit log. Failed credentials are rate-limited per remote IP in process (10
attempts per five-minute window, with bounded state). This is defense in depth, not a
distributed limiter: keep the console behind a trusted TLS reverse proxy and configure
shared edge-level rate limiting when running multiple replicas. Do not trust
client-supplied forwarded-IP headers for the limiter key. The console is read-only and has no PostgreSQL connection. Apply migrations 021 and 022 before starting this version. Telegram usernames are synchronized when users next use /start. The console's Users view opens a read-only user dossier with profile identifiers, friend list, activity totals, and the latest 100 messages across that user's conversations.

For an SSH tunnel from your workstation:

```bash
ssh -L 8787:127.0.0.1:8787 <server>
```

Then open `http://127.0.0.1:8787` locally. Disable the console by setting
`ADMIN_CONSOLE_ENABLED=false` or removing the setting.


## Telegram Mini App

The optional Mini App server is disabled by default. It authenticates the original
`Telegram.WebApp.initData` string, verifies Telegram's HMAC, enforces a five-minute
authentication window, and atomically rejects replay through Social Core's PostgreSQL
replay store. Browser sessions use an HttpOnly, Secure, SameSite=Strict cookie containing the opaque
Social Core access token and session ID; the token is never returned to JavaScript.
Every protected operation validates the token against Social Core's persistent session
records, so expiry and revocation apply across server instances. Login throttling uses
the shared PostgreSQL-backed rate limiter. Message sends and friend-request creation also use
separate shared PostgreSQL-backed token buckets per Social Core session, with independent
retry-after responses when a limit is reached. All POST requests require an HTTPS
same-origin Origin header and an `application/json` content type. API responses are
non-cacheable and include cross-origin/resource isolation headers. Request bodies are capped at 20 KB; message payloads validate the recipient UUID, message length, and any supplied idempotency key. Malformed JSON and oversized bodies receive distinct 400/413 responses, while unexpected server failures return a generic 500 response without exposing internal error details.

On first Mini App authentication, the server creates a basic profile from the verified Telegram first and last names when the account does not already have one. The Mini App currently supports profile and notification views, friend lists, sending and
accepting friend requests, removing and blocking friends, conversation lists, private
message sending/history, and presence heartbeats. Message history is refreshed while a
conversation is open and is marked read by the server when fetched. Logging out clears the browser cookie, disconnects the active presence lease, and attempts to revoke the underlying Social Core session.

### Mini App HTTP API contract

All paths below are same-origin. Except for the initial Telegram authentication request,
they require the `sc_mini_session` cookie issued by the server. Every POST requires an
HTTPS same-origin `Origin` header and `application/json`. The browser must not send
Social Core access tokens or account IDs as authentication credentials.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/telegram` | Verify Telegram initData and create the browser session. |
| GET | `/api/me` | Read the authenticated profile. |
| GET | `/api/friends` | List friends and their profiles. |
| GET | `/api/requests` | List incoming friend requests. |
| GET | `/api/conversations` | List private conversations. |
| GET | `/api/messages?conversationId={id}` | Read conversation history; fetching it marks the conversation read. |
| GET | `/api/read-receipts?conversationId={id}` | Read participants' last-read positions. |
| GET | `/api/presence` | Read friends' online/offline presence. |
| GET | `/api/notifications` | Read notifications and unread count. |
| POST | `/api/messages` | Send a message using `recipientId`, `body`, and optional `clientMessageId`. |
| POST | `/api/friend-requests` | Send a request using the target `username`. |
| POST | `/api/requests/{requestId}/accept` | Accept an incoming request. |
| POST | `/api/requests/{requestId}/reject` | Reject an incoming request. |
| POST | `/api/friends/{userId}/remove` | Remove a friend. |
| POST | `/api/friends/{userId}/block` | Block a friend. |
| POST | `/api/auth/logout` | Disconnect presence and revoke the current session. |

Successful reads return JSON resources; successful mutations return the created resource
or a small confirmation object. The adapter uses stable error codes rather than exposing
internal exceptions:

| HTTP status | Error codes / meaning |
| --- | --- |
| 400 | `INVALID_JSON`, `INIT_DATA_REQUIRED`, `INVALID_MESSAGE`, `INVALID_USERNAME`, `CONVERSATION_REQUIRED`, invalid resource ID. |
| 401 | `UNAUTHENTICATED` — missing, malformed, duplicate, expired, or revoked session cookie. |
| 403 | `ORIGIN_REJECTED` or a protected Social Core operation was denied. |
| 404 | `NOT_FOUND` or `USER_NOT_FOUND`. |
| 405 | `METHOD_NOT_ALLOWED`. |
| 413 | `BODY_TOO_LARGE` — request body exceeds 20 KB. |
| 415 | `JSON_REQUIRED` — POST content type is not JSON. |
| 429 | `AUTH_RATE_LIMITED`, `MESSAGE_RATE_LIMITED`, or `FRIEND_REQUEST_RATE_LIMITED`; response includes `retryAfterSeconds`. |
| 500 | `INTERNAL_ERROR` — unexpected failures are redacted. |
| 503 | `SESSION_REVOCATION_FAILED` — logout could not confirm revocation; the browser cookie is still cleared. |

For message retries, generate one `clientMessageId` per logical send and reuse it when
the network result is uncertain. Do not generate a new key for a retry of the same message.
The server passes this key to Social Core's idempotent messaging operation. A new message
must receive a new key.

Set `MINI_APP_ENABLED=true`, then configure `MINI_APP_HOST` and `MINI_APP_PORT`.
The server defaults to loopback port 8790. Publish it only behind HTTPS, then configure
the bot's Main Mini App URL with @BotFather. The app is available at `/` on that host.
Do not test the Secure cookie over plain HTTP; use a local TLS reverse proxy or a trusted
HTTPS tunnel.

The Mini App keeps no server-side session map: its cookie resolves directly to the
persistent Social Core session. This supports multiple server instances and restarts,
provided they share the same Social Core PostgreSQL database and HTTPS origin. Logout
revokes the underlying session, invalidating the cookie on every instance. When using a
reverse proxy, preserve the public HTTPS Host and same-origin request headers; do not
trust arbitrary forwarded client IP headers.


### Replica and update-delivery constraint

The bot sample currently uses grammY long polling and keeps its Telegram-user-to-access-token cache and callback aliases in process memory. Treat this bot process as a **single active replica**. A restart loses the cache and causes users to authenticate again; separate replicas do not share cached access tokens or callback aliases. Running multiple long-polling replicas against the same bot token can also cause competing update consumers and duplicate or missed processing. Do not horizontally scale this sample by simply starting additional copies.

For a multi-replica deployment, first move Telegram update ingestion to a single webhook ingress (or a deliberately coordinated update consumer), then replace the process-local session/alias state with a shared, expiry-aware store or a stateless design. Keep access tokens encrypted at rest if they must be persisted; never store raw bearer tokens in a general-purpose cache or logs. The Mini App server is separate: its opaque session cookie resolves directly against Social Core's PostgreSQL session records and is already compatible with multiple instances sharing the same database and HTTPS origin.
