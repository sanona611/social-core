# Game Data event settlement

Stage 19.13 adds trusted-host settlement for completed timed events.

## Settlement

Call `runtime.gameEventSettlements.settle` after the event's scheduled end. The operation snapshots all scored participants (up to 10,000), their final scores, and competition ranks. Equal scores share a rank; the next rank is the position after the tie (for example, 1, 1, 3).

Reward tiers use inclusive rank ranges. Ranges must be valid and non-overlapping. Every participant with a rank in a configured range receives the corresponding immutable reward definition. Participants outside configured ranges remain in the snapshot without a reward.

A settlement is unique per app/event. Retrying with the same actor and reward policy returns the original snapshot. A different actor or policy conflicts. A cancelled event cannot be settled.

## Reward distribution

Use `entries` to read the immutable ranking snapshot and `distribute` to grant rewards in bounded batches. Reward grants use deterministic idempotency keys and the existing wallet ledger. If a process stops after the wallet grant but before the settlement row is marked, retrying safely resolves to the same reward grant and ledger entry.

`distribute` returns the number granted by that call and the exact number of remaining pending rewards. It may be called repeatedly until `remaining` is zero. Multiple workers can safely retry the same batch because the reward and wallet layers enforce idempotency.

## Trust and limits

- Settlement and distribution are trusted-host APIs only. Derive `actorId` from authenticated operator context.
- Validate game outcomes and anti-cheat signals before accepting scores; settlement does not validate gameplay.
- A settlement snapshots scored participants only; players without a score are not ranked.
- Maximum 10,000 scored participants and 100 reward tiers per event.
- No real-money payments, dynamic reward calculation, scheduler, automatic event closure, or client-facing settlement API is included.
- Event definitions, scores, settlement headers, and ranking fields are immutable. Only a pending reward entry can transition once to its granted ledger reference.
