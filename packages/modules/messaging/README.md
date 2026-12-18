# Messaging module

Friend-only, app-scoped direct messages for SocialCore V2.

## Setup

Register the friendships module before messaging. Messaging declares that dependency and uses the same PostgreSQL tenant transaction contract.

```ts
createMessagingModule({ database })
```

## API

- `getOrCreateConversation(actor, participantUserId)`
- `send(actor, { recipientUserId, body, idempotencyKey })`
- `listConversations(actor, { limit?, before? })`
- `listMessages(actor, conversationId, { limit?, before? })`
- `createMessageCursor(lastMessage)`

Sending and reading history require an accepted friendship and no block in either direction. Conversation and message queries are scoped to the authenticated actor. Message bodies are trimmed and limited to 4,000 characters; idempotency keys are unique per app and sender. Reusing a key with different content or recipient returns `IDEMPOTENCY_CONFLICT`.

Cursors are opaque base64url encodings of the stable `(createdAt, id)` tuple. Pass the last item of a page to `createMessageCursor` for the next page.

The module does not implement rate limiting, attachments, group chats, edits, deletes, or unread receipts; hosts should apply abuse controls at their API boundary.
