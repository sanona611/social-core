# SocialCore

A reusable, game-agnostic social platform core designed for multiple games and applications.

## Status

**Foundation phase.** The repository currently provides TypeScript domain contracts for identity, selective sharing consent, and an application registry service. Database adapters, authentication adapters, persistence, and API routes are not implemented yet.

## Core architecture

- Every game is an isolated application (`AppId`).
- Every application has its own `AppUserId`; app accounts may exist without a global identity.
- A user may optionally link app accounts to a `GlobalUserId` after proving control of each account.
- Authentication providers (Telegram, Google, Apple, email, passkeys, phone, or custom providers) are adapters. Provider subjects are never SocialCore user IDs.
- Cross-app sharing is denied by default and requires separately recorded, revocable consent for each permission and app pair.
- Messages, conversations, moderation evidence, and admin audit data are app-scoped and are never shared through profile consent.
- Application boundaries must be enforced by server-side authorization and database constraints, not client-side filtering.

## App registry

The registry defines each consuming game/application independently. It supports registration, lookup, listing, activation, and suspension through a persistence port. Storage adapters must enforce unique constraints on both `app_id` and `slug`; service-level pre-checks alone are not sufficient under concurrent requests.

## Development

- TypeScript-first domain package.
- Modular monolith before microservices.
- PostgreSQL adapter behind explicit ports.
- No dependency on Telegram, NestJS, or a specific game.
- Stable contracts and tests before extracting runtime features.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the accepted architecture and extraction sequence.
