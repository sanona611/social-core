# @social-core/moderation

App-scoped reporting and moderation capability for SocialCore V2.

## Capabilities

- User and direct-message reports with bounded descriptions.
- Evidence snapshots for reported messages; snapshots are immutable at the database layer.
- Reviewer-only report queues and decisions.
- Warn, message removal, messaging restriction, account suspension and ban actions.
- Reversible restrictions with immutable action history.
- Appeals submitted by the affected account and decided under a separate permission.
- PostgreSQL tenant isolation through forced row-level security.

## Setup

Enable the moderation capability alongside profiles and messaging. Supply an explicit server-side authorizeReviewer callback. It must resolve permissions from trusted server identity and must never trust client-provided role or permission claims.

```ts
const moderation = createModerationModule({
  database,
  authorizeReviewer: (actor, permission) => authorization.authorize(actor, permission),
});
```

The callback is required. A missing reviewer authorization implementation fails at module construction.

## Data handling

Report descriptions and appeal statements are limited and should not contain secrets. Message evidence is captured when the report is created so later message edits or removal cannot rewrite the review record. Evidence and action history are append-only. Every query is scoped by the trusted transaction app ID.

Apply PostgreSQL migration 008 before enabling the module.
