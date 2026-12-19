# Game Data achievements

Stage 19.9 adds immutable, app-scoped achievement definitions and trusted-host unlocks.

## Definitions

- Achievement codes are stable and immutable. Register a new code to change a definition.
- An achievement may be standalone or require a minimum total XP on a registered progression track.
- An achievement may reference an immutable reward definition. The reward's currency, amount, and system account remain controlled by the reward module.
- Progression and reward references are validated at registration and enforced by composite foreign keys.

## Unlocking

Call `social.gameAchievements.unlock(...)` only after the trusted game server validates the relevant game event and eligibility.

- Unlocks are append-only and unique per app, achievement, and player.
- An app-scoped idempotency key and request hash make retries safe; reusing the key or achievement with a different request is a conflict.
- If a progression requirement is configured, the player's current server-side XP total must meet it before unlock.
- If a reward is configured, the service grants it through the existing wallet-backed reward service using a deterministic idempotency key. Retrying an unlock also retries the reward operation, so a transient reward failure can be recovered without creating a second unlock or wallet credit.
- Unlock and wallet reward are separate transactions. A failed reward grant does not roll back the already-recorded achievement; retry the same unlock request to complete the reward.

## Trust boundary

- Registration and unlock are trusted-host APIs; no client-writable achievement endpoint is exposed.
- Never accept client claims as proof of achievement. Validate match results, event authenticity, anti-cheat signals, and eligibility in the host/game server.
- Definitions and unlock records are app-scoped, protected by forced PostgreSQL RLS, and immutable/append-only through ordinary runtime roles.
- The player-facing facade does not expose achievement unlock mutations.

## Example

```ts
await social.gameAchievements.register({
  appId,
  achievementCode: "first.victory",
  description: "Win the first match",
  progressionTrackCode: "account.level",
  minimumTotalXp: "100",
  rewardCode: "victory.bonus",
});

// After the host validates the match result and XP requirement:
const result = await social.gameAchievements.unlock({
  appId,
  appUserId,
  achievementCode: "first.victory",
  idempotencyKey: `first-victory:${serverIssuedMatchId}`,
});

console.log(result.unlock.unlockId, result.reward?.amountMinor);
```

This stage does not implement automatic achievement evaluation, quests, badges UI, leaderboards, season logic, or client claims. The host decides when to evaluate an achievement and calls the trusted API.
