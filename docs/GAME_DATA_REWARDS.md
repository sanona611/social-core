# Game Data rewards

Stage 19.7 adds a deliberately small, trusted-host reward grant primitive on top of the existing virtual-currency wallet.

## Reward definitions

- Definitions are app-scoped and immutable.
- Each definition binds a stable reward code to one registered currency, a positive integer amount in minor units, a provisioned system account key, and a description.
- Changing an amount or currency requires registering a new reward code. Existing definitions are not edited in place.
- Definitions do not contain executable rules, formulas, scripts, schedules, or client-controlled parameters.

## Grant execution

Use `social.gameRewards.grant(...)` only after the host game's trusted server has validated the game event, match result, progression condition, or other eligibility rule.

The grant request contains the player, reward code, app-scoped idempotency key, and optional bounded metadata. It does not accept an amount, currency, or system-account override. Those values come from the immutable reward definition.

The grant is recorded through the existing wallet credit operation. A PostgreSQL trigger verifies that the ledger credit matches the registered reward definition and inserts the reward-grant record in the same transaction as the wallet balance update and ledger insert. A failed validation or insert rolls back the entire operation.

The app-scoped idempotency key is shared with the wallet ledger. Replaying the same request returns the original ledger/grant result without another credit; reusing the key with a different payload is a conflict.

## Trust boundary

- Reward registration and grant execution are trusted-host APIs, not methods on the player client facade.
- Never grant rewards based only on client claims. Validate eligibility and anti-cheat signals in the host/game server before calling the grant API.
- Never expose the database pool, raw wallet service, reward service, or system-account provisioning to clients or untrusted extensions.
- The player facade remains read-only for wallet balance and history.
- Reward definitions and grant records are app-scoped and protected by forced PostgreSQL RLS.
- Ledger entries remain append-only. The reward grant record references the matching ledger row.

## Explicit exclusions

This stage does not implement a game-specific rule engine, automatic reward scheduling, quests, achievements, match validation, anti-cheat, paid purchases, real-money payments, a store, exchange rates, player trading, or reward claims from clients. Those decisions remain in the trusted host/game backend.

## Example

```ts
// Trusted backend initialization:
await social.gameWallet.registerCurrency({
  appId,
  code: "COIN",
  decimalPlaces: 0,
  displayName: "Coins",
});
await social.gameWallet.provisionSystemAccount({
  appId,
  currencyCode: "COIN",
  accountKey: "rewards",
});
await social.gameRewards.register({
  appId,
  rewardCode: "daily.login.v1",
  currencyCode: "COIN",
  amountMinor: "25",
  systemAccountKey: "rewards",
  description: "Daily login reward",
});

// After the game server validates eligibility:
const result = await social.gameRewards.grant({
  appId,
  appUserId,
  rewardCode: "daily.login.v1",
  idempotencyKey: `daily-login:${serverIssuedEventId}`,
});
```

Generate idempotency keys from a stable, server-validated event identifier. Do not generate a fresh random key for every retry.
