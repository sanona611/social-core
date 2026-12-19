# Game Data quests

Stage 19.10 introduces immutable app-scoped quest definitions, ordered objectives, player quest state, and append-only progress events.

## Definitions

A quest contains one or more objectives. Each objective has a stable code and a positive target count. Definitions and objective rows are immutable; publish a new quest code when changing a live quest. A quest may award XP on a configured progression track and may reference an immutable wallet-backed reward definition.

## Trusted execution

Only the trusted game server should register quests, start them, and report objective progress. Validate the underlying game event, player identity, eligibility, and anti-cheat signals before recording progress. Never accept a client-provided progress count or completion claim.

Progress is event-based: callers submit a positive increment, not a replacement total. App-scoped idempotency keys and request hashes make retries safe. PostgreSQL transactions serialize updates per player quest, cap progress at the objective target, and mark the quest complete only when every objective reaches its target.

Completion rewards use the existing progression and reward services with deterministic idempotency keys. A reward failure does not erase the completed quest; retry the same progress operation to resume reward delivery safely.

## Example

```ts
await social.gameQuests.register({
  appId,
  questCode: "daily.explorer",
  description: "Explore the region",
  objectives: [
    { objectiveCode: "visit.locations", description: "Visit locations", targetCount: "3" },
    { objectiveCode: "collect.maps", description: "Collect maps", targetCount: "2" },
  ],
  progressionTrackCode: "account.level",
  xpReward: "50",
  rewardCode: "explorer.chest",
});

await social.gameQuests.start({
  appId, appUserId, questCode: "daily.explorer",
  idempotencyKey: `start:${serverIssuedSessionId}`,
});

// Call only after validating the corresponding server-side event.
await social.gameQuests.recordProgress({
  appId, appUserId, questCode: "daily.explorer",
  objectiveCode: "visit.locations", amount: "1",
  idempotencyKey: `visit:${serverIssuedVisitId}`,
});
```

This stage does not implement scheduling, daily reset windows, repeatable quest instances, client claim endpoints, quest UI, or automatic game-event evaluation.
