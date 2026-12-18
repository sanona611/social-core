# Analytics

App-scoped, read-only aggregate metrics for authorized operators.

## Capabilities
- Overview counts for profiles, active users, accepted friendships, messages, notifications and activity events.
- Daily activity series with active users, messages and activity events (1–90 days).
- Authorization callback is mandatory; every query runs inside the app-scoped database transaction.
- No raw message bodies, profile fields, user identifiers or event payloads are returned.
- Uses existing V2 tables; no additional migration or persistent tracking schema is required.

## Usage
Create the module with a database adapter and an explicit `authorize(actor)` callback. Register it with SocialCore, then call `overview(actor)` or `dailyActivity(actor, { days: 30 })`.

Metrics are based on recorded SocialCore activity. Active users are distinct actors with activity-feed events in the selected period; this is not a full session/DAU definition unless applications publish appropriate activity events.
