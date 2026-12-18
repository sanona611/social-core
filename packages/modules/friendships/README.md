# Friendships Module

Optional app-scoped friendship and blocking services for SocialCore V2.

- Every operation validates an Actor issued by the current SocialCore instance.
- Tenant scope is derived from the module's immutable app context and the transaction's appId.
- Friend requests are unique per unordered user pair; pending duplicates and existing friendships are rejected.
- Requests can be accepted/rejected by the recipient and cancelled by the sender.
- Blocking is directional, prevents requests in either direction, and atomically ends an existing pending/accepted relationship.
- Unblocking removes only the block created by the acting user.
- Friend and request listings are tenant-scoped and return immutable result objects.
- Database RLS is required; apply PostgreSQL migration version 3 before enabling this module.

The module deliberately does not authenticate raw user IDs. The host must authenticate requests and pass a trusted ActorContext.

Run `npm install`, `npm run typecheck`, and `npm test` in this package.
