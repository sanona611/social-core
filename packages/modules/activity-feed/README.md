# Activity Feed

App-scoped activity events for a user's accepted friends.

- Events default to `friends` visibility; `private` events are never included in feeds.
- Feed reads require a current accepted friendship and exclude either-direction blocks.
- Cursor pagination is stable on `(created_at, event_id)`.
- Idempotency is scoped to `(app_id, actor_user_id, idempotency_key)`.
- Payloads are JSON objects limited to 8 KiB. Event types use lowercase dotted identifiers.
- Register after the friendships module and provide the shared `DatabaseAdapter`.

The feed evaluates relationships at read time. Removing a friendship or blocking a user immediately removes their events from the reader's feed.
