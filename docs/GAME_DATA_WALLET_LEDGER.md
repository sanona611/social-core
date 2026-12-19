# Game Data wallet and economy foundation

Stage 19.6 establishes the relational storage boundary for app-scoped virtual currencies. It is not a payment processor and does not execute game-specific reward rules.

## Monetary representation

- Currency definitions are app-scoped and immutable. A semantic change requires a new currency code; existing balances are never reinterpreted.
- All arithmetic uses integer minor units stored as PostgreSQL `numeric(38,0)`. JavaScript APIs must represent amounts as validated decimal strings, never floating-point numbers.
- `decimal_places` is display metadata only. It must not be used to convert a floating-point amount into a ledger value.
- Amounts must be positive, bounded by the service's configured maximum, and validated before reaching SQL.

## Accounts and ledger

- A wallet account is either `player` or `system`. Player accounts are bound to an existing `social_app_accounts` row; system accounts are trusted app-scoped clearing accounts.
- The mutable account balance and immutable ledger are updated in the same PostgreSQL transaction.
- Each ledger row is a balanced double-entry movement: debit one source account and credit one destination account by the same positive amount.
- Operation kinds constrain account roles in the database: `credit` is system-to-player, `debit` is player-to-system, and `transfer` is player-to-player.
- Ledger rows are append-only. The database rejects UPDATE and DELETE, and validates the account roles on INSERT.
- A unique app-scoped idempotency key and canonical request hash prevent a retried logical operation from moving funds twice. Reusing a key with a different payload is a conflict.
- Balance updates must lock accounts in deterministic account-id order, check sufficient funds, and update both sides before inserting the ledger row, all within one transaction. Any failure rolls back the complete movement.
- Transfers must not permit negative balances, cross-app movement, cross-currency movement, or source/destination identity.

## Trust boundary

- Currency registration, system-account provisioning, credits, debits, and transfers are trusted-host operations only.
- The authenticated player facade may read only the current player's balance and bounded transaction history. It must derive `appId` and `appUserId` from the verified principal; callers must not supply a player identity.
- No client-facing method may mint currency, set a balance, write ledger rows, choose system accounts, or bypass idempotency.
- Reward calculation, purchase fulfillment, real-money payment, exchange rates, trading policy, and anti-cheat decisions remain the responsibility of trusted host/game services.
- Tenant isolation is enforced with forced PostgreSQL RLS and the existing per-app runtime role model.

## Storage

Migration `030_game_data_wallet_ledger.sql` creates:

- `social_game_wallet_currencies`: immutable currency definitions.
- `social_game_wallet_accounts`: per-app player/system accounts and current integer balance.
- `social_game_wallet_ledger`: append-only balanced movements and idempotency records.

Financial history is intentionally retained: account foreign keys use restrictive deletion semantics where ledger references exist. Account deletion must not silently erase ledger history; a future lifecycle workflow should deactivate or anonymize player accounts without mutating journal rows.

## Stage boundary

Stage 19.6 provides the virtual-currency wallet foundation. Stage 19.7 adds immutable reward definitions and trusted-host reward grants; see [Game Data rewards](GAME_DATA_REWARDS.md). Reward grants are validated against definitions and recorded atomically with the wallet ledger. No production-readiness or load-capacity claim is made by these modules alone.
