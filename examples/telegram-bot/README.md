# Social Playground — Telegram Bot

A small, button-based Telegram bot for exercising Social Core with real Telegram accounts. It uses the existing Social Core PostgreSQL schema and does not require a Mini App or a public HTTP server: grammY long polling makes outbound Telegram Bot API requests.

## What is included

- Telegram bot onboarding and app-local Social Core account provisioning.
- A signed, short-lived backend assertion for bot-based Telegram identity.
- One-time Social Core credential nonce consumption.
- Profile creation and username registration.
- Username lookup, friend requests, accepting requests, friends list, removing friends, blocking and unblocking users.
- Private messaging and conversation listing.
- Reply keyboard and inline action buttons.

## Security model

Telegram Bot API updates are received over the authenticated bot polling connection. The backend never accepts a Telegram ID from a user-supplied command as proof of identity. Instead, it takes the sender ID from the trusted update, creates a Social Core one-time credential nonce, signs a 120-second assertion with `BOT_ASSERTION_SECRET`, and passes it through Social Core's configured provider verifier. Social Core validates the signed claims and atomically consumes the nonce before provisioning the account.

The assertion secret, bot token, database credentials, and access tokens must remain server-side. Do not log them or commit `.env`. The current sample caches access tokens in process memory; a restart causes users to authenticate again on their next interaction. This is intentional for the first real-user test; durable refresh-token storage can be added after the end-to-end flow is validated.

## Requirements

- Node.js 20+
- PostgreSQL 14+
- Social Core migrations 001–021 applied to the target database.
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
to the audit log. The console is read-only and has no PostgreSQL connection. Apply migration 021 before starting this version. Telegram usernames are synchronized when users next use /start. The console's Users view opens a read-only user dossier with profile identifiers, friend list, activity totals, and the latest 100 messages across that user's conversations.

For an SSH tunnel from your workstation:

```bash
ssh -L 8787:127.0.0.1:8787 <server>
```

Then open `http://127.0.0.1:8787` locally. Disable the console by setting
`ADMIN_CONSOLE_ENABLED=false` or removing the setting.


## Telegram Mini App (initial foundation)

The optional Mini App server is disabled by default. It serves the initial profile, friends,
and conversation views and authenticates using the original `Telegram.WebApp.initData`
string. The server verifies the Telegram HMAC, enforces a five-minute auth window, and
atomically rejects replay through Social Core's PostgreSQL replay store. Browser sessions
use an HttpOnly, Secure, SameSite=Strict cookie; Social Core access tokens are never
returned to JavaScript. The in-memory session map is intended for this single-process sample;
use a shared session store before running multiple server instances.

Apply `MINI_APP_ENABLED=true`, then configure `MINI_APP_HOST` and `MINI_APP_PORT`.
The server defaults to loopback port 8790. Publish it only behind HTTPS, then configure
the bot's Main Mini App URL with @BotFather. The app is available at `/` on that host.
Do not test the Secure cookie over plain HTTP; use a local TLS reverse proxy or a trusted
HTTPS tunnel. The initial UI is read-only; message sending and live updates are the next
implementation stage.
