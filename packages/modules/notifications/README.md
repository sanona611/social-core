# Notifications Module

Tenant-scoped in-app notifications for SocialCore V2.

## Setup

```ts
createNotificationsModule({ database })
```

## API

- `create(actor, { recipientUserId, type, payload? })`
- `list(actor, { limit?, before?, unreadOnly? })`
- `markRead(actor, notificationId)`
- `markAllRead(actor)`
- `delete(actor, notificationId)`

Actors must be issued by the owning SocialCore instance. All reads and mutations are restricted to the authenticated recipient. Notification types use lowercase identifiers such as `friend.request`; payloads must be JSON serializable and are limited to 8 KiB.

The module is independent of Friendship. A trusted server-side integration can create notifications in response to domain events without introducing a hard module dependency.
