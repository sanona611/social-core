# Notification outbox operations

## Delivery guarantee

The outbox worker provides **at-least-once delivery**, not exactly-once delivery. A provider may accept a notification while the worker loses its lease or fails to persist the acknowledgement. The event can then be claimed and delivered again.

- Make delivery handlers idempotent.
- Use the stable event identifier or event key as the provider's idempotency key when the provider supports one.
- Do not treat a successful handler return as proof that the outbox row has been acknowledged.
- Monitor duplicate delivery signals and provider-side idempotency outcomes.

## Claim and lease lifecycle

A claim increments the attempt count and assigns a lease token and expiry. A later worker may reclaim an event after the lease expires. The lease token fences stale workers: an acknowledgement or retry update using an old token is rejected.

The worker processes its claimed events sequentially. Keep handler execution within the configured lease duration, or choose a lease duration that safely covers provider latency. The current worker does not renew leases while a handler is running.

## Failure and recovery behavior

- Handler failure: the worker attempts to schedule a retry with capped exponential backoff and jitter, or moves the event to the dead-letter state after the configured maximum attempts.
- Acknowledgement failure: the worker enters the failure path and attempts to persist a retry. If the acknowledgement had committed but its response was lost, the retry update is fenced by the dispatched state and will not requeue that event.
- Retry persistence failure: the batch rejects and stops processing. Events already claimed but not yet handled remain leased until expiry; another worker can reclaim them after the lease expires.
- Process termination: any claimed but unfinished events remain unavailable until their leases expire, then become eligible for reclamation.

The worker's polling loop reports batch errors through its optional error observer and continues polling after the configured interval. Ensure the observer itself is non-blocking and does not leak secrets.

## Operational guidance

- Alert on oldest pending age, sustained ready backlog, repeated lease expiry, dead-letter growth, and retry persistence errors.
- Size batch count and lease duration against measured provider latency; large batches with slow sequential handlers can cause later events in the batch to expire before processing.
- Keep provider credentials outside event payloads and logs.
- Review dead-letter events before requeueing; requeueing intentionally makes them eligible for another delivery attempt.
- Test recovery with the production PostgreSQL version and realistic concurrent workers before increasing worker replicas.
