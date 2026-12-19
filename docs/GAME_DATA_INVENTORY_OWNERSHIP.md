# Game Data Stage 19.5 — Catalog, Inventory, and Item Ownership

**Status:** Design and implementation kickoff  
**Branch:** `feat/game-data-inventory-ownership`  
**Prerequisites:** Stages 19.2–19.4 (player saves, schema-versioned collections, declared equality queries)

## Objective

Add a domain-specific item model for games that need a catalog of available items and durable player ownership. Keep this separate from generic player save documents and collection JSON.

## Domain boundaries

### Catalog — what exists

- App-scoped item definitions with stable developer-defined item keys.
- Definitions include a bounded display/category payload and explicit ownership mode:
  - **stackable:** represented by a positive quantity per player and item key, with a configured maximum stack.
  - **unique:** represented by individual immutable instance IDs; instances may carry bounded JSON attributes.
- Item definitions are versioned/immutable. Changing semantic properties creates a new definition version; existing ownership remains linked to the definition version it was granted under.
- Catalog registration is a trusted host operation, never a player operation.

### Ownership — what a player owns

- Stack balances and unique item instances are relational records, not JSONB save documents.
- All ownership is scoped by app and verified player identity.
- Grant/revoke/consume operations are trusted backend operations. A client cannot grant itself items or choose another player.
- Every mutating operation requires an idempotency key scoped to app and operation. Replays return the original result and must not apply a second mutation.
- Quantity changes are atomic, bounded, and reject underflow/overflow. Unique-instance creation and ownership changes are transactional.
- Generic `gameData.player` and collection writes remain unsuitable for currency, purchases, paid ownership, or reward grants.

### Equipped — what is currently used

- Equipped state is separate from ownership.
- Equipment slots reference owned unique instances and enforce one item per slot.
- A player may only equip an instance they currently own and whose catalog definition permits equipment.
- Removing/replacing equipment never deletes ownership.
- Stackable consumables are not equip targets in this initial scope.

## Trust and transaction model

- Catalog writes and ownership grants/revocations/consumption are trusted host operations.
- Player-facing reads derive app/player IDs from the verified principal.
- Player-facing equip/unequip is permitted only after server-side ownership and catalog checks; it cannot change ownership quantity.
- PostgreSQL transactions enforce ownership checks, idempotency, quantity bounds, and equipped-slot consistency.
- Forced RLS and tenant-scoped foreign keys protect every app-owned table.
- No arbitrary game scripts, client-supplied SQL, or client-selected actor IDs are accepted.
- The host game server remains authoritative for purchases, rewards, match results, and anti-cheat decisions.

## Initial API direction

Trusted host surface (exact names may be adjusted to match implementation conventions):

- Register immutable catalog item definitions.
- Grant/revoke stack quantities or create/revoke unique instances.
- Consume stack quantities with idempotency.
- Inspect ownership for trusted server workflows.

Protected player surface:

- List owned stack balances and unique instances.
- Read catalog details for owned items.
- Equip/unequip eligible unique instances in named slots.
- Read current equipped slots.

The player facade must never expose grant, revoke, catalog registration, or arbitrary inventory mutation.

## Explicit non-goals

- Wallet/currency/ledger and real-money purchases.
- Trading, gifting, marketplace, auctions, or cross-player transfers.
- Crafting, loot tables, drop generation, reward calculation, or game-rule execution.
- Arbitrary nested inventory containers, weight/capacity simulation, durability timers, or stack splitting/merging APIs.
- Cross-app catalog sharing.
- Client-authoritative reward grants.
- Dynamic SQL or per-request DDL.

## Delivery sequence

1. Finalize relational schema and migration with forced RLS, constraints, idempotency records, and safe foreign keys.
2. Implement immutable catalog registration and validation.
3. Implement atomic trusted ownership operations for stackable and unique items.
4. Implement protected player inventory reads.
5. Implement equip/unequip as a separate ownership-checked relation.
6. Add unit tests and real PostgreSQL integration tests for concurrency, idempotency, tenant isolation, ownership boundaries, and rollback.
7. Document API examples and migration/operational constraints.

## Acceptance criteria

- Two apps cannot read or mutate each other's catalog or inventory.
- A player cannot read another player's inventory through the protected facade.
- Duplicate idempotency keys never duplicate a grant or consume.
- Concurrent grants/consumes preserve exact quantities and configured limits.
- A unique instance cannot be equipped by a player who does not own it.
- Replacing or clearing an equipped slot does not alter ownership.
- Invalid item definitions, stack bounds, and item modes fail closed.
- CI, real PostgreSQL integration tests, and CodeQL pass on the exact PR head before merge.

## Performance note

No production capacity claim is made by unit or local integration tests. Inventory query plans and concurrent mutation behavior require representative staging load tests before production sizing.
