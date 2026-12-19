# Game Data progression

Stage 19.8 adds a generic, trusted-host XP progression primitive.

## Tracks and levels

- Tracks are app-scoped and immutable.
- A track defines cumulative XP thresholds. The first threshold must be `0`; each subsequent threshold must be strictly larger.
- Threshold index 1 is level 1, index 2 is level 2, and so on. For example, `["0", "100", "250"]` means level 1 starts at 0 XP, level 2 at 100 XP, and level 3 at 250 XP.
- The threshold list is configuration, not an embedded game rule engine. Register a new track code to change a progression curve.

## XP awards

Use `social.gameProgression.award(...)` only from trusted backend code after validating the game event and the player's eligibility.

- XP is awarded as positive integer units; floating-point XP is not accepted.
- Each award is an append-only event with an app/track-scoped idempotency key and request hash.
- Replaying the same key and payload returns the original event. Reusing the key with a different payload is a conflict.
- A PostgreSQL trigger updates the player's aggregate XP in the same transaction as the event insert.
- Progress is derived from the immutable threshold list. The API returns total XP, current level, XP earned within the current level, and XP remaining to the next level.
- Events and track definitions cannot be updated or deleted through ordinary runtime roles.

## Trust boundary

- Track registration and XP awards are trusted-host APIs. No client-facing award endpoint is provided.
- Never award XP from a client-supplied value or event without server-side validation.
- The host game server remains responsible for match validation, anti-cheat, quests, achievements, season rules, rank decay, and any game-specific eligibility logic.
- The progression tables are app-scoped and protected by forced PostgreSQL RLS.

## Example

```ts
await social.gameProgression.registerTrack({
  appId,
  trackCode: "account.level",
  levelThresholds: ["0", "100", "250", "500", "900"],
  description: "Account level",
});

// After validating a server-side event:
const result = await social.gameProgression.award({
  appId,
  trackCode: "account.level",
  appUserId,
  amountXp: "40",
  idempotencyKey: `match-complete:${serverIssuedMatchId}`,
});

console.log(result.progress.level, result.progress.totalXp);
```

The same service exposes `getTrack`, `getProgress`, and bounded `history` reads. It does not calculate XP rewards, decide eligibility, implement ranks or leaderboards, or expose client-writable progression.
