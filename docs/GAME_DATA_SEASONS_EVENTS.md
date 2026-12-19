# Game Data seasons and events

Stage 19.11 adds app-scoped seasonal windows, time-bounded events, trusted score events, and bounded leaderboards. Stage 19.12 adds trusted live-operation controls, participant capacity, per-player participation limits, and immutable operator history.

## Seasons

A season has an immutable code, title, IANA timezone, and UTC start/end instants. Store timestamps as absolute instants (JavaScript Date values); the timezone is descriptive calendar context for host presentation and does not change timestamp comparison. Season status is derived at read time:

- scheduled: current time is before startsAt
- active: startsAt <= now < endsAt
- completed: current time is at or after endsAt

Definitions are immutable. Publish a new season code rather than editing a season after creation.

## Events

Events belong to one season and their full time window must be contained in the season window. Event definitions are also immutable. Events do not require a scheduler or background worker; status is derived from the configured time window.

## Trusted scoring

Only trusted game-server code may record score increments. Validate match results, participation, anti-cheat signals, and player identity before calling recordScore. The client must never submit authoritative points or leaderboard positions.

Score increments are positive integer strings, not replacement totals. PostgreSQL records append-only score events and updates the player/event aggregate in one transaction. App-scoped idempotency keys and request hashes make retries safe, including retries after an event has closed. New score events are accepted only while both the season and event windows are active.

Event leaderboards and season leaderboards are read-only and bounded to 1–100 rows. Ordering is score descending, then player ID ascending for deterministic ties. Season totals sum scores from all events in that season.

## Example

~~~ts
await social.gameSeasonsEvents.registerSeason({
  appId,
  seasonCode: "winter.2026",
  title: "Winter Season",
  timezone: "Europe/Berlin",
  startsAt: new Date("2026-12-01T00:00:00Z"),
  endsAt: new Date("2027-03-01T00:00:00Z"),
});

await social.gameSeasonsEvents.registerEvent({
  appId,
  seasonCode: "winter.2026",
  eventCode: "launch.week",
  title: "Launch Week",
  startsAt: new Date("2026-12-05T00:00:00Z"),
  endsAt: new Date("2026-12-12T00:00:00Z"),
});

// Only after the backend validates the game result:
await social.gameSeasonsEvents.recordScore({
  appId,
  appUserId,
  seasonCode: "winter.2026",
  eventCode: "launch.week",
  points: "250",
  idempotencyKey: "match:<serverIssuedMatchId>:season-score",
});

const leaderboard = await social.gameSeasonsEvents.getSeasonLeaderboard({
  appId,
  seasonCode: "winter.2026",
  limit: 50,
});
~~~

This stage does not implement client score submission, automatic event scheduling, recurring event generation, season rollover, prize distribution, or a frontend leaderboard. Hosts can use the existing quest, progression, and reward services to implement game-specific season completion and prize policies; this module does not automatically grant them.


## Live operations (Stage 19.12)

Live controls are stored separately from immutable event definitions. They do not rewrite the scheduled event window:

- `social.gameLiveOperations.get(...)` reads operational state and active participant count.
- `setEnabled(..., enabled)` pauses or resumes a non-cancelled event.
- `cancel(..., reason)` permanently cancels an event and requires a 1–500 character reason. A cancelled event cannot be re-enabled.
- `setLimits(..., capacity, maxParticipationsPerPlayer)` configures an optional active-participant capacity and a lifetime join-count limit per player.
- `join(...)` and `leave(...)` manage participation. Joining is serialized per event so concurrent requests cannot exceed capacity. Rejoining consumes another participation allowance.
- `participants(...)` and `history(...)` return bounded pages.

Only trusted host code may call this service. Supply `actorId` from the authenticated operator context, never from an untrusted request body. For `join` and `leave`, derive `appUserId` from the verified player principal rather than client-supplied identity. The append-only operation history records actor, action, details, and timestamp in the same transaction as each successful management mutation. Participation is required before score submission; disabled or cancelled events reject new scores. Idempotent score retries still return the original result after the event closes or is disabled.

Example:

~~~ts
await social.gameLiveOperations.setLimits({
  appId, seasonCode: "winter.2026", eventCode: "launch.week",
  actorId: trustedOperatorId, capacity: 500, maxParticipationsPerPlayer: 1,
});
await social.gameLiveOperations.setEnabled({
  appId, seasonCode: "winter.2026", eventCode: "launch.week",
  actorId: trustedOperatorId, enabled: false,
});
const operations = await social.gameLiveOperations.history({
  appId, seasonCode: "winter.2026", eventCode: "launch.week", limit: 50,
});
~~~
