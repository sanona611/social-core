# Observability, logging, and alerting

This document defines the observability contract between SocialCore and its consuming host. SocialCore is a backend library, not an HTTP server or telemetry collector. The host owns metric exposition, log shipping, tracing, dashboards, alert routing, and incident response. This contract intentionally does not select Prometheus, OpenTelemetry, a cloud vendor, or a logging package.

## Current capabilities and boundaries

| Area | Existing capability | Operational owner |
| --- | --- | --- |
| Database readiness | `social.health.check()` performs a bounded PostgreSQL probe and returns `ready/not_ready` plus `up/down/unknown`. | Host exposes a private readiness endpoint and records probe outcomes. |
| Liveness | No dedicated SocialCore liveness API. | Host process and event-loop health endpoint. |
| PostgreSQL pool | Runtime accepts `pg.Pool` configuration or an externally owned pool. | Host instruments the actual pool(s), including a separate control-plane pool. |
| Notification outbox | Per-app stats include pending, ready, scheduled, leased, dispatched, dead-lettered, and oldest pending timestamp. Dead-letter listing and requeue operations exist. | Host polls stats at a bounded interval and exports metrics. |
| Worker outcomes | `runOnce()` returns claimed, delivered, retried, dead-lettered, and lease-lost counts. The worker accepts an optional `onError` observer. | Host wraps each batch and supplies a non-blocking, redacting error observer. |
| Maintenance | Batch methods return deleted-row counts for presence leases, rate-limit buckets, credential nonces, and Telegram replays. | Host records duration, success/failure, and returned counts. |
| Audit integrity | `social.auditVerification.verify({ appId })` verifies an app's audit chain. | Host schedules verification and alerts on invalid chains or verification failures. |
| HTTP request metrics | No HTTP server, request middleware, or metrics endpoint is provided. | Consuming API records request rate, latency, status codes, and correlation IDs. |
| Application logs/traces | No logging or tracing backend is imposed by the library. | Host supplies structured logs and distributed tracing. |

The admin monitoring API is for authorized, audited access to application users, messages, and conversations. It is not an infrastructure metrics endpoint and must not be used as one.

## Metric contract

Use low-cardinality metric labels. Never label metrics with user IDs, message IDs, event IDs, correlation IDs, raw error messages, tokens, or arbitrary request paths. Where per-app visibility is required, use a bounded, approved app identifier or aggregate across apps.

### Host and HTTP layer

Recommended measurements:

- `http_requests_total`: counter by route template, method, and status class.
- `http_request_duration_seconds`: histogram by route template and method.
- `http_in_flight_requests`: gauge.
- `process_uptime_seconds`, `process_resident_memory_bytes`, `process_heap_used_bytes`, and event-loop delay/utilization.
- Restart count and deployment version/commit as dashboard metadata, not unbounded labels.

### PostgreSQL pools

For every pool, including control-plane and worker pools when separate, sample the supported `pg.Pool` counters:

- `totalCount`, `idleCount`, and `waitingCount`.
- Derived utilization: `(totalCount - idleCount) / max), where the configured pool maximum is known.
- Connection acquisition latency, connection errors, query duration, and query failures from host-owned instrumentation around calls.

Do not infer database-wide capacity from one process's pool. Calculate the connection budget across replicas, workers, migration jobs, administration tools, and reserved PostgreSQL slots. Alert on sustained waiting/saturation, not a single short sample. Avoid adding SQL text or parameter values to metric labels.

### Notification outbox and worker

Poll `social.admin.notificationOutbox.getStats({ appId })` at a bounded interval and export:

- `socialcore_outbox_pending`
- `socialcore_outbox_ready`
- `socialcore_outbox_scheduled`
- `socialcore_outbox_leased`
- `socialcore_outbox_dead_lettered`
- `socialcore_outbox_oldest_pending_age_seconds` (derive from `oldestPendingAt` and the poll timestamp; omit or set zero when no pending event exists).

Record each `runOnce()` result as batch counters for claimed, delivered, retried, dead-lettered, and lease-lost events, plus batch duration. Count thrown batch errors separately. Treat these as monotonic counters in the host telemetry layer; the returned batch values themselves are per-batch deltas.

The outbox is at-least-once. A successful provider handler does not prove that the database acknowledgement was committed. Monitor provider idempotency outcomes and duplicate-delivery signals where available.

### Maintenance and audit

For each scheduled maintenance batch, record duration, success/failure, and the returned deleted-row counts. Record schedule lag and last-success timestamp in the host scheduler.

Record audit-chain verification duration and outcome per app. An invalid chain is a security incident signal; a verification query failure is an observability/availability failure and must not be reported as a valid chain.

## Structured logging contract

Emit one structured event per line (JSON is suitable). Recommended common fields:

- `timestamp` in UTC RFC 3339 format.
- `severity`, `service`, `environment`, `version`, and source commit.
- `event` as a stable, bounded event name.
- `request_id` or `correlation_id` when available.
- `app_id` only where operationally required and approved.
- `duration_ms`, outcome, and a stable error code.
- Error class/name and a sanitized stack trace only in protected logs.

Redact or omit:

- Passwords, database URLs, access/refresh tokens, session secrets, API keys, bot tokens, signing keys, and authorization headers.
- OIDC assertions, Telegram init data, raw provider payloads, cookies, and full request/response bodies.
- Message bodies, private profile fields, email addresses, phone numbers, and external identity subjects unless a separately approved, access-controlled diagnostic workflow requires them.

Do not log raw SQL parameters. Avoid logging event payloads from the notification outbox. The worker's error value is intentionally reduced to a bounded error name before persistence; host observers should preserve that same redaction discipline.

The host should propagate a validated correlation ID through request logs, audit events, and outbound provider calls where supported. Do not trust an arbitrary client-supplied value without length/character validation.

## Alert policy

Set thresholds from measured staging and production baselines, contractual SLOs, and recovery objectives. The conditions below define what to alert on; they deliberately do not prescribe universal numeric thresholds.

| Signal | Alert condition | Initial response |
| --- | --- | --- |
| Readiness | Sustained `not_ready` or database probe failures across the service. | Check PostgreSQL availability, network/TLS, credentials, connection budget, and pool wait. |
| Pool saturation | `waitingCount > 0` sustained, pool utilization near its configured maximum, or connection acquisition timeouts. | Check replica/worker count, long-running queries, leaked clients, and database connection limits. |
| HTTP availability | 5xx rate or request latency breaches the service SLO. | Identify affected route/version; inspect dependency latency and recent deployments. |
| Outbox backlog | Oldest pending age or ready backlog exceeds the delivery objective; backlog grows across successive polls. | Check worker liveness, provider health/rate limits, handler latency, and database pool saturation. |
| Dead letters | Any unexpected increase or rate above the app's approved threshold. | Inspect sanitized error category and provider status; review before requeue. |
| Lease loss/retry failures | Sustained lease-lost events, repeated batch errors, or retry persistence failures. | Check worker overlap, lease duration versus provider latency, DB availability, and process termination. |
| Maintenance | Scheduled batch misses its expected completion window or repeatedly fails. | Inspect scheduler execution, DB load, and bounded batch configuration. |
| Audit chain | Verification reports invalid records or cannot complete within its operational window. | Preserve evidence, restrict privileged access, and follow the security incident process. |
| Backup/restore | Backup job fails, backup age exceeds the RPO, or scheduled restore drill fails. | Follow the backup/restore runbook; do not treat a successful dump command as a restore test. |
| Host resources | Memory, event-loop delay, disk, or database storage breaches host-defined limits. | Identify workload growth, leaks, disk pressure, or database maintenance needs. |

Use warning and critical severities with separate persistence windows to avoid paging on transient spikes. Route critical alerts to an owned on-call rotation. Every alert must have an owner, a runbook, and a tested notification path.

## Dashboards and SLOs

Maintain at least these dashboard views:

1. **Service:** request rate, 4xx/5xx rate, p50/p95/p99 latency, in-flight requests, process restarts, memory, and event-loop delay.
2. **Database:** pool total/idle/waiting per process, acquisition latency, query latency/errors, PostgreSQL active connections, saturation, storage, and replication/backup health where applicable.
3. **Outbox:** pending/ready/leased/dead-lettered counts, oldest pending age, delivered/retried rates, lease loss, batch duration, and provider error categories.
4. **Operations/security:** maintenance last-success and duration, audit verification outcomes, migration version/checksum, backup freshness, and restore-drill status.

Define explicit SLOs for API availability and latency, notification delivery age, and recovery objectives before production launch. Measure them over agreed rolling windows. Do not claim an SLO is met until production telemetry has been collected over the agreed period.

## Implementation guidance for the consuming host

1. Instrument the host HTTP framework and each actual PostgreSQL pool; keep telemetry export out of request-critical paths.
2. Expose separate liveness and readiness endpoints. Readiness may call `social.health.check()`; liveness should only reflect process health.
3. Supply a non-blocking `onError` callback to the notification worker and wrap batch execution to capture returned counters and duration.
4. Poll per-app outbox stats with bounded concurrency and a configurable interval. Do not run a full-table scan or poll every app on every HTTP request.
5. Wrap maintenance and audit verification schedules with duration/outcome metrics.
6. Propagate correlation IDs and emit redacted structured logs. Ensure log shipping failure does not crash the API or worker.
7. Keep dashboards, alert rules, retention, access control, and paging configuration in the host deployment repository.

Do not add a metrics exporter or vendor SDK to SocialCore until the consuming host, deployment target, and telemetry standard have been selected. An adapter interface can be introduced later if multiple hosts need a shared instrumentation contract.

## Production acceptance checklist

- [ ] Host exposes separate liveness and readiness endpoints without leaking internals.
- [ ] All PostgreSQL pools are included in a measured connection budget and expose pool-wait metrics.
- [ ] HTTP request rate, errors, and latency are recorded by route template.
- [ ] Outbox backlog age, retries, lease loss, and dead letters are visible and alerted.
- [ ] Maintenance jobs and audit verification report last-success, duration, and failures.
- [ ] Logs are structured, correlated, access-controlled, and redacted.
- [ ] Dashboards and alerts have owners, runbooks, and tested delivery paths.
- [ ] API and notification SLOs, RPO, and RTO are explicitly approved.
- [ ] Backup and restore alerts are connected to the procedures in [PostgreSQL backup, restore, and DR](./POSTGRES_BACKUP_RESTORE_DR.md).

This document defines an integration contract. It does not mean telemetry collection, alert routing, on-call ownership, production SLOs, or backup automation have been deployed or verified.
