# Game Data Stage 19.3 — Schemas and Collections

**Status:** Implementation in progress — schema versions and initial collection document API are present; PostgreSQL/RLS integration validation remains pending  
**Target:** `feat/game-data-schema-collections` → `main`  
**Prerequisite:** Stage 19.2 minimal player save API

## Goals

Add opt-in structure for games that outgrow the simple player save document, without adding configuration or migration requirements to small games.

Stage 19.3 introduces:
- App-scoped named collections.
- Immutable, explicitly versioned JSON document schemas.
- Validation at the service boundary.
- Optimistic concurrency for collection document updates.
- Bounded cursor pagination.
- Optional declared query indexes; no unrestricted JSONPath or arbitrary SQL filters.

The existing `gameData.player.get/update` API and migration 025 remain compatible.

## Non-goals

Catalog, inventory/ownership, equipped state, wallet/ledger, arbitrary aggregation, full-text search, cross-collection joins, stored scripts, and object storage are not part of this stage.

## Domain model

### Collection

A collection is an app-scoped logical namespace with a stable developer-defined name. A record is identified by an app-local record ID and belongs to exactly one collection. Collection names and record IDs are validated, bounded strings; neither is interpreted as SQL.

Collection documents are JSON objects and have a monotonically increasing record version. A write may include `expectedVersion`; a stale precondition returns a stable conflict error rather than overwriting newer data.

### Schema

A schema is registered for one app and collection and has an immutable positive integer version. Publishing a change creates a new version; existing versions are never overwritten. Each record stores the schema version used to validate it.

The initial validator supports a deliberately bounded JSON Schema subset:
- `type`: object, array, string, number, integer, boolean, null
- `properties`, `required`, `additionalProperties`
- `items`
- `enum`
- `minimum`, `maximum`, `minLength`, `maxLength`
- `minItems`, `maxItems`

Unsupported keywords are rejected at schema registration. Validation must be deterministic, depth-bounded, key-bounded, and size-bounded. No remote references, custom formats, regular-expression execution, or executable code are accepted.

Collection document writes require a registered schema version. This keeps validation deterministic and makes the schema version attached to each record explicit.

### Query and pagination

Reads support:
- Fetch one record by ID.
- List records using a stable keyset cursor ordered by immutable record ID.
- A bounded page size with a conservative default and a hard maximum.

Filtering is limited to declared, scalar, equality-queryable fields. Query/index declarations are app-scoped and validated against the collection schema. Arbitrary JSONPath, client-provided SQL fragments, unbounded scans, and unrestricted sort expressions are prohibited.

Index creation is an explicit trusted control-plane operation. It must use deterministic, safely quoted identifiers and be covered by migration/integration tests before being exposed publicly.

## Authorization and trust boundaries

- All collection operations are tenant-scoped by app ID and protected by PostgreSQL RLS.
- Player-facing operations derive player identity from the verified SocialCore principal; callers cannot select another player.
- Trusted schema registration and index management are not exposed through the public player facade.
- Generic collection writes are not a wallet, purchase, paid-ownership, or reward-grant API.
- Any future operator API must be explicitly trusted and separately permissioned.

## Proposed facade shape

The protected player facade currently exposes `get`, `put`, and `list`. `put` requires `expectedVersion` (use `0` only when creating a new record); `list` uses a validated last-ID keyset cursor. Schema registration remains a trusted host operation through `runtime.gameDataSchemas`. Example:

```ts
runtime.client.gameData.collections.get({
  ...request,
  collection: "quests",
  documentId: "chapter-1",
});

runtime.client.gameData.collections.list({
  ...request,
  collection: "quests",
  limit: 25,
  cursor,
});

runtime.client.gameData.collections.put({
  ...request,
  collection: "quests",
  id: "chapter-1",
  data: { status: "completed" },
  expectedVersion: 3,
});
```

The public player facade remains self-scoped. Collection ownership scope (player-owned versus app-owned) must be explicit in the API and persistence model; it must never be inferred from an arbitrary client-supplied user ID.

## Storage direction

Use additive PostgreSQL migrations and relational metadata:
- App/collection/schema-version metadata.
- Immutable schema-version documents.
- Collection records with app scope, collection name, record ID, JSONB document, schema version, record version, and timestamps.
- Forced RLS policies matching the repository's existing tenant model.
- Composite keys and indexes that support bounded keyset pagination.

Do not alter the existing `social_player_game_data` table to store every future game domain. Keep simple player saves separate from named collections.

## Acceptance criteria

1. Existing Stage 19.2 player save API remains source- and behavior-compatible.
2. Game Data remains opt-in per app.
3. A collection can be used without registering a schema.
4. Registered schemas are immutable and versioned.
5. Unsupported schema keywords and invalid documents fail with stable domain errors.
6. Updates support compare-and-set through `expectedVersion`.
7. Pagination is deterministic and bounded; the cursor is a validated document ID and remains scoped to the authenticated app/player. It is not a signed authorization token.
8. Tenant isolation is verified with real PostgreSQL runtime roles and RLS.
9. Player-facing operations cannot read or write another player's records.
10. No wallet, catalog, ownership, or purchase authority is added to generic collection writes.
11. Unit, facade, migration, PostgreSQL integration, build, CI, and CodeQL checks pass.

## Delivery sequence

- 19.3a: finalize public contracts, bounded schema validator, schema metadata persistence.
- 19.3b: collection record persistence, RLS, optimistic concurrency, pagination.
- 19.3c: protected facade, integration tests, examples, and operational documentation.

Each substage is delivered through a feature branch and pull request. No direct commits to `main`.
