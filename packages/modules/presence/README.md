# Presence module

App-scoped ephemeral presence with trusted actors, heartbeat TTL, last-seen timestamps, explicit offline state, and per-user visibility.

## Usage

Inject a `PresenceStore` into `createPresenceModule`. `InMemoryPresenceStore` is provided for tests, local development, and single-process deployments. Production multi-instance deployments should provide a shared store (normally Redis) implementing the same contract. The module has no Redis or database dependency.

- `heartbeat(actor)`: marks the actor online and refreshes the TTL (default 60 seconds).
- `goOffline(actor)`: marks the actor offline.
- `get(actor, userId)` / `getMany(actor, userIds)`: returns visible presence only; batches are capped at 200.
- `setVisibility(actor, visible)`: hides or reveals the actor's presence.

A store implementation must namespace every key by both app ID and user ID, expire online leases automatically, retain last-seen metadata after lease expiry, and enforce atomic refresh semantics. Do not expose store methods directly to clients; all calls must pass through trusted server-issued actors.

Presence is intentionally ephemeral and is not included in PostgreSQL migrations. Redis is optional and is supplied by the host application through the `PresenceStore` interface.
