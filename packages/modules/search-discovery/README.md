# Search & Discovery

Tenant-scoped user directory backed by public profile fields.

- Search matches display names (case-insensitive substring), with a 2–80 character query.
- Results exclude the requesting user and either-direction blocks.
- Only discoverable profiles are returned; discoverability defaults to enabled for backward compatibility.
- The owner can disable discovery with `setDiscoverable(actor, false)`.
- Optional filters: all users, accepted friends, or non-friends.
- Stable keyset pagination orders by normalized display name and user ID.
- Register after `profiles` and `friendships`; uses the shared `DatabaseAdapter`.

Search returns only user ID, display name, bio, avatar reference, relationship label, and profile creation time. It does not expose private account or authentication data.
