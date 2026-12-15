# SocialCore

Game-agnostic, multi-application social platform core.

## Current foundation

- App registry contracts and service.
- Optional cross-app identity linking with paired, single-use ownership proofs.
- Explicit, permission-scoped consent engine (default deny).
- Append-only audit domain service and tamper-evident persistence contract.

## Audit adapter requirements

Audit events are app-scoped and require an actor, action, outcome, resource type, and correlation ID. Do not put credentials, tokens, request bodies, message contents, or moderation evidence in audit metadata.

A production adapter must append events only, enforce tenant scope in the database, and maintain a per-app cryptographic hash chain using canonical serialization and a modern hash (for example SHA-256). Sequence allocation, previous-hash lookup, event insert, and chain-head update must be one serialized transaction. Restrict database permissions so the runtime role cannot update or delete audit rows. Export/backup and retention controls must preserve verifiability.

## Development

Requires Node.js 20+.

```bash
npm install
npm run typecheck
npm test
npm run build
```

The current tests compile contract assertions; they are not yet runtime integration or database security tests.
