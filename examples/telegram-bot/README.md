# Social Playground — Telegram Bot

A small, button-based Telegram bot for exercising Social Core with real Telegram accounts. It uses the existing Social Core PostgreSQL schema and does not require a Mini App or a public HTTP server: grammY long polling makes outbound Telegram Bot API requests.

## What is included

- Telegram bot onboarding and app-local Social Core account provisioning.
- A signed, short-lived backend assertion for bot-based Telegram identity.
- One-time Social Core credential nonce consumption.
- Profile creation and username registration.
- Username lookup, friend requests, accepting requests, friends list.
- Private messaging and conversation listing.
- Reply keyboard and inline action buttons.

## Security model

Telegram Bot API updates are received over the authenticated bot polling connection. The backend never accepts a Telegram ID from a user-supplied command as proof of identity. Instead, it takes the sender ID from the trusted update, creates a Social Core one-time credential nonce, signs a 120-second assertion with `BOT_ASSERTION_SECRET`, and passes it through Social Core's configured provider verifier. Social Core validates the signed claims and atomically consumes the nonce before provisioning the account.

The assertion secret, bot token, database credentials, and access tokens must remain server-side. Do not log them or commit `.env`. The current sample caches access tokens in process memory; a restart causes users to authenticate again on their next interaction. This is intentional for the first real-user test; durable refresh-token storage can be added after the end-to-end flow is validated.

## Requirements

- Node.js 20+
- PostgreSQL 14+
- Social Core migrations 001–020 applied to the target database.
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

Messages are in this bot's private conversation workflow, not Telegram-to-Telegram DMs.

## Current MVP boundary

The bot is a functional integration sample, not a hosted service. It uses long polling and must remain running. It intentionally does not include group chat, feeds, public posts, Google login, or moderation workflows.
