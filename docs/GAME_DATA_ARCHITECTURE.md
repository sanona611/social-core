# Game Data Extension — Architecture Proposal

**Status:** Stage 19.1 design proposal  
**Target:** SocialCore public repository, `main`  
**Implementation status:** Stage 19.2 minimal player save API and PostgreSQL storage are implemented on this feature branch; advanced modules remain proposals.

## 1. Purpose

Game Data is an optional, game-agnostic extension for storing player-owned game state. It must support a small game with a few values and a large game with many item types and custom attributes without forcing both games through the same amount of configuration.

The governing developer-experience rule is:

> **Simple by default; complexity is opt-in and progressive.**

A game must be able to start with a small API and add validation, catalogs, inventory, transactions, and advanced query features later without changing storage engines or rewriting its existing data.

Game Data must remain independent of Profiles, Friendships, Messaging, Presence, and other social capabilities. A social-only application must not acquire a Game Data dependency.

## 2. Product boundaries

Game Data stores game-domain data, not social identity or arbitrary application infrastructure.

In scope:
- Player save data and custom attributes.
- Progression values such as level, stage, XP, and counters.
- Catalog definitions such as available avatars, skins, equipment, and other game items.
- Player ownership/unlocks and currently equipped selections.
- Transactional operations for sensitive values such as currency and inventory.
- Optional schema validation, versioning, collections, and query/index support.

Out of scope:
- Authentication, account identity, or social relationships.
- Executing game scripts or arbitrary stored code.
- Replacing the game's authoritative simulation, anti-cheat, or result validation.
- Storing large binary assets in PostgreSQL. Store opaque asset references; binary content belongs in an object-storage adapter.
- Treating client-submitted values as trusted gameplay outcomes.

The host game's trusted backend remains responsible for validating game rules, match results, purchases, rewards, and other authoritative decisions.

## 3. Progressive developer experience

These are ergonomic stages, not separate products, databases, or mandatory configuration modes.

### 3.1 Start small — zero-config player data

A small game should be able to save a few values without defining collections, registering schemas, or designing database tables.

Illustrative runtime-facade API (the host supplies the trusted app ID and the incoming Bearer header):

```ts
const request = {
  appId, // selected by trusted host routing/configuration
  authorizationHeader: incomingAuthorizationHeader,
};

const updated = await runtime.client.gameData.player.update({
  ...request,
  patch: {
    tutorialCompleted: true,
    bestLevel: 4,
    selectedAvatar: "avatar-03",
  },
});

const save = await runtime.client.gameData.player.get(request);
```

The runtime derives the player identity from the verified request context. The caller supplies the app scope and authentication header required by the existing protected facade, but cannot supply an arbitrary `appUserId` for the self-service player API.

The simple API should support:
- Read the current player's data.
- Patch selected fields without replacing unrelated fields.
- Explicitly guarded deletion/reset operations are a future extension; Stage 19.2 currently implements read and patch-update only.
- A predictable result and stable error contract.
- Safe size and key limits, with documented defaults.

This API is for ordinary, non-economic save data. It must not silently turn a client-writable JSON document into a trusted wallet or ownership system. Do not store authoritative `coins`, premium currency, purchase receipts, paid-item ownership, or reward grants here: a player who can call the generic write API can change those fields. Keep authoritative balances and entitlements in trusted backend-managed transactional modules.

### 3.2 Add structure when the game needs it

As a game grows, developers may opt into:
- Named namespaces or collections.
- JSON Schema (or a compatible validator contract) for field types and constraints.
- Schema versions and controlled migrations.
- Queryable fields and declared indexes.
- Pagination and batch operations.

A developer should be able to introduce these capabilities incrementally. Existing simple player data must remain readable and migratable; adopting a schema must not require moving to another storage engine.

### 3.3 Use dedicated domain modules for advanced behavior

Games with economies and item systems can opt into dedicated services:
- Catalog: what items or content exist.
- Inventory/ownership: what a player owns or has unlocked.
- Equipped state: what the player currently uses.
- Wallet/ledger: balances and immutable transaction history.
- Progression: validated stage, XP, rank, and milestone transitions.

These modules provide stronger domain constraints than generic key/value updates. They are optional; a game that only needs two player fields should not need to configure them.

## 4. Separate catalog, ownership, and equipped state

These are distinct concepts and must not be collapsed into one JSON document.

### Catalog

Defines the available game content: stable item ID, type, metadata, availability, and optional price/entitlement metadata. Catalog entries are app-scoped and managed by trusted game operators or backend workflows.

### Ownership

Records that a player owns or has unlocked a catalog item. Ownership is a durable domain fact, not a client-editable field. Grant, revoke, consume, and transfer operations require explicit authorization and audit semantics.

### Equipped state

Records the item currently selected for a slot or purpose. An equipped item must be owned (or otherwise explicitly usable under a documented entitlement rule). Changing equipped state must validate that rule transactionally.

Example: a game with 10 free avatars and 5 paid avatars defines 15 catalog entries. Players receive ownership records for the free avatars and acquire paid-avatar ownership only through a trusted purchase/reward flow. The selected avatar is stored separately as equipped state.

## 5. Storage architecture

Use one PostgreSQL-backed engine with different storage representations for different guarantees.

### Relational tables

Use relational records and constraints for data whose integrity matters across concurrent requests:
- Wallet accounts and ledger entries.
- Inventory ownership and item instances.
- Catalog identity and uniqueness.
- Equipped slots and ownership references.
- Idempotency records and transactional operation metadata.

These structures need foreign keys, uniqueness, atomic transactions, and indexes. A balance must not be implemented as an unconstrained JSONB number.

### JSONB

Use JSONB for flexible, game-specific attributes and save documents:
- Simple player save data.
- Optional custom entity attributes.
- Schema-governed extension fields.
- Metadata that does not need relational constraints for every property.

Do not put the entire game state, all item ownership, and all economy history into one unbounded JSONB document. Large documents increase write contention, make partial updates harder, and weaken integrity guarantees.

### Object storage and cache

Large images, models, audio, and other binary assets should be stored outside PostgreSQL through an object-storage adapter. PostgreSQL stores opaque references and metadata.

Redis may be added later for cache or transient state, but it is not required for the initial Game Data design and must not become the source of truth for durable ownership or balances.

## 6. Tenant and player isolation

All Game Data records are scoped to the SocialCore application. Player-owned records additionally carry the app-local player identity.

Conceptual ownership key:

```text
(app_id, app_user_id)
```

Requirements:
- Resolve app and actor identity from SocialCore's verified request context.
- Never trust client-supplied player IDs for self-service player operations.
- Enforce application scope in service queries and persistence operations.
- Add database-level tenant protections consistent with the repository's existing PostgreSQL/RLS model.
- Keep trusted operator/catalog operations separate from player-facing operations.
- Ensure one app cannot read or mutate another app's data.
- Do not let a player grant currency, create ownership, alter purchase status, or write privileged progression fields through the generic save API.

The current runtime facade pattern is the integration reference: tenant-facing operations pass through the protected executor, permissions are checked, and the principal is obtained from the authenticated request context. Game Data should follow that pattern rather than exposing raw persistence methods to clients.

## 7. Authorization and trust model

Use distinct permission families, with least privilege:
- `gameData.player.read`
- `gameData.player.write`
- `gameData.inventory.read`
- `gameData.inventory.manage` (trusted backend/operator only)
- `gameData.catalog.read`
- `gameData.catalog.manage` (trusted operator only)
- `gameData.wallet.read`
- `gameData.wallet.transact` (trusted backend only)

Exact names are provisional and must be reconciled with the repository's authorization conventions during implementation.

A public client must not receive a trusted server credential or a raw admin facade. Purchase validation and reward grants must be initiated by the host's trusted backend. The library can enforce the trust boundary and transaction semantics, but it cannot independently prove that a game result or external payment is legitimate.

## 8. Consistency, concurrency, and audit

The engine must define behavior for concurrent updates rather than relying on last-write-wins for every operation.

Required design properties:
- Atomic patch/update semantics for a player's simple save data.
- Optimistic concurrency/version checks where overwrites could lose updates.
- Idempotency keys for retryable grants, purchases, and wallet transactions.
- Atomic wallet balance change plus ledger insertion.
- Non-negative balance and domain constraints enforced transactionally.
- Unique ownership constraints to prevent duplicate grants where duplicates are not supported.
- Atomic validation of ownership before equipping an item.
- Audit events for privileged economic and ownership changes.
- Stable error codes for insufficient balance, invalid item, duplicate operation, stale version, and forbidden mutation.

The wallet ledger is the durable transaction history. The balance is a transactional projection maintained consistently with the ledger; it is not a client-controlled field.

## 9. Schema evolution and limits

Schema registration is optional. When enabled:
- Schemas are versioned and immutable after publication; changes create a new version.
- Validation happens at the service boundary before persistence.
- Migration behavior is explicit, testable, and reversible where possible.
- Unknown fields follow a documented policy (reject, preserve, or allow); do not silently strip data.
- Schema changes must not corrupt existing player saves.

The engine must also define configurable, bounded limits for document size, key count, nesting depth, collection page size, batch size, and query cost. Defaults should protect the service without requiring small games to tune them.

## 10. Proposed API shape

The following is the implemented Stage 19.2 facade surface. Both methods require the protected request fields; `update` receives its data under `patch`. They return the runtime's `SocialCoreApiExecution` envelope.

```ts
const request = { appId, authorizationHeader: incomingAuthorizationHeader };

const readResult = await runtime.client.gameData.player.get(request);
const updateResult = await runtime.client.gameData.player.update({
  ...request,
  patch: { tutorialCompleted: true, stage: 4 },
});
```

The persistence adapter applies a shallow top-level JSONB merge: keys present in `patch` replace the corresponding top-level values, while other top-level keys remain unchanged. Nested objects are replaced as values; they are not recursively merged. The SQL operation is atomic, so concurrent updates to different keys are preserved. If concurrent updates target the same key, the last transaction to commit wins. Stage 19.2 returns an incrementing `version` but does not yet accept an `expectedVersion` precondition; callers needing conflict detection must serialize those writes until a compare-and-set API is added.

Future extensions (not implemented in Stage 19.2):

```ts
runtime.client.gameData.collections.get("quests", { id: "..." })
runtime.client.gameData.collections.upsert("quests", { id: "...", status: "done" })
runtime.client.gameData.catalog.list()
runtime.client.gameData.inventory.list()
runtime.client.gameData.inventory.equip({ slot: "avatar", itemId: "avatar-03" })
runtime.client.gameData.wallet.getBalance()
```

Wallet mutation APIs must not be exposed as generic player-data writes.

## 11. Integration with the current repository

The current codebase already has:
- A runtime service graph and tenant-facing `SocialCoreClient` facade.
- A protected request executor that resolves the authenticated principal.
- App-scoped identity types and capability checks.
- PostgreSQL persistence adapters and ordered SQL migrations.
- Tests for tenant isolation, authorization, and runtime facade behavior.

The implementation should therefore be incremental:
1. Add an opt-in `gameData` capability without changing existing social defaults.
2. Introduce Game Data domain types and service contracts.
3. Add a dedicated PostgreSQL persistence adapter and additive migrations.
4. Expose player-facing methods through the protected client facade.
5. Keep trusted catalog, inventory grant, and wallet operations behind a separate trusted server/operator boundary.
6. Add tenant-isolation, authorization, concurrency, idempotency, and migration tests.
7. Add a minimal-game example before introducing advanced collections or economy modules.

No existing social module should import or depend on Game Data.

## 12. Delivery stages and acceptance criteria

Suggested implementation sequence after this design is reviewed:

- **19.1 Architecture:** agree on boundaries, progressive DX, storage split, and trust model.
- **19.2 Minimal Player Data:** implemented on this branch: app-scoped JSONB read/patch, protected facade, opt-in capability, migration 025, and service tests.
- **19.3 Schema and Collections:** opt-in validation, versions, collections, pagination, bounded queries.
- **19.4 Catalog and Inventory:** catalog definitions, ownership, equipped state, trusted grants.
- **19.5 Wallet and Transactions:** ledger, atomic balance operations, idempotency, audit.
- **19.6 Hardening and Performance:** abuse limits, tenant/RLS tests, concurrency tests, realistic benchmarks, operational docs.

Stage 19.1 is accepted when:
- A small game can use Game Data without defining schemas or collections.
- Advanced features remain opt-in and use the same underlying engine.
- Catalog, ownership, and equipped state are separate.
- Critical economic and ownership data use transactional relational models.
- Player identity and app scope come from the trusted request context.
- No social feature depends on Game Data.
- The API does not claim to validate game outcomes or prevent cheating by itself.

---

**Decision principle:** The developer should pay for complexity only when the game actually needs it. SocialCore should provide a simple path that can grow into stronger domain capabilities without forcing every game to adopt them at the beginning.
