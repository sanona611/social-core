# Game Data Stage 19.4 — Declared Query Indexes

**Status:** Implementation in progress  
**Branch:** `feat/game-data-query-indexes`  
**Prerequisite:** Stage 19.3 schema-versioned collections

## Scope

Stage 19.4 adds one deliberately narrow query shape: equality against a declared top-level scalar property in a specific immutable schema version.

Supported scalar types are string, number, integer, and boolean. The value is validated against the selected schema, including its minimum/maximum and enum constraints. Nested paths, arrays, objects, nulls, range operators, sorting, arbitrary expressions, joins, and aggregations are not supported.

## Trusted index declaration

A trusted host registers an index through `runtime.gameDataCollections.declareQueryIndex({ appId, collection, schemaVersion, field })`.

The field must:
- Exist as a top-level property in the selected schema version.
- Have a supported scalar type.
- Use the bounded field-name format `^[a-z][A-Za-z0-9_]{0,63}$`.

Declarations are immutable and unique per app, collection, schema version, and field. A changed schema version gets its own declarations. Index registration is a control-plane operation and must never be exposed directly to untrusted player input.

## Player query API

The protected player facade exposes:

```ts
runtime.client.gameData.collections.query({
  ...request,
  collection: "inventory",
  schemaVersion: 1,
  field: "category",
  equals: "potion",
  limit: 25,
  cursor,
});
```

The app and player IDs are derived from the verified principal. Query results are restricted to that player, app, collection, and schema version. The query requires a matching index declaration.

Pagination is deterministic by immutable document ID, uses a keyset cursor, and accepts page sizes from 1 through 100 (default 50). The cursor is a continuation position, not an authorization token.

## PostgreSQL implementation

Migration 028 creates app-scoped immutable query-index metadata with forced RLS. Runtime roles receive read access to declarations and insert access only through the trusted schema/index registration path.

A shared GIN index using `jsonb_path_ops` supports JSONB containment. The query uses a fixed parameterized SQL statement and a metadata `EXISTS` check; field names and values are parameters, never SQL identifiers or fragments. No per-request DDL or dynamic SQL is generated.

The query includes app ID, player ID, collection, schema version, declared field, scalar equality, and keyset cursor predicates. Existing primary-key ordering continues to support deterministic pagination.

## Limits and non-goals

- One equality predicate per query.
- Top-level scalar fields only.
- No arbitrary JSONPath, SQL, filter trees, range comparisons, or user-selected sort order.
- No cross-player or app-wide search API.
- No custom per-field indexes or index lifecycle automation.
- No domain authority for currency, purchases, inventory ownership, or rewards.

## Verification

Tests cover schema-bound index declaration, unindexed-field rejection, enum/type validation, bounded pagination, PostgreSQL GIN-backed equality reads, and RLS isolation of query-index metadata and collection documents.
